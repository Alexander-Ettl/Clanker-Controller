//! People & Agents bridge: a loopback-only MCP endpoint for 24/7 cloud agents such as
//! OpenAI Dots (`docs/plans/dots-bridge-and-people.md`, "The bridge").
//!
//! - Binds `127.0.0.1` only; the user's own tunnel (Tailscale Funnel, OpenAI Secure MCP
//!   Tunnel, …) exposes it.
//! - MCP Streamable HTTP, stateless, JSON responses only (never SSE): `POST /mcp` and
//!   `POST /mcp/<token>`. The path token is the primary auth path because ChatGPT custom
//!   connectors only offer "OAuth" or "No authentication"; `Authorization: Bearer` works too.
//! - Tokens are never stored: `<sessionDir>/people/bridge.json` holds their SHA-256, compared
//!   in constant time. The matching entry decides the agent identity and its visible projects.
//! - 16 tools (`tool_definitions`). An agent reads redacted chats, files and Git history of the projects it was
//!   granted, exchanges messages and tasks, and hands back patches. It cannot run a command: a local job
//!   waits for the user, and a patch lands by itself only for a task the user sent with full access.
//! - Protocol: MCP 2026-07-28 (stateless, `server/discover`) and the older `initialize` revisions on one endpoint.
//! - Every call runs on a blocking thread, so a slow search does not hold up other requests. Calls that write
//!   take their contact's lock (`BridgeCtx::write_lock`), so check-then-append steps stay atomic.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use clanker_core::chat_store::is_valid_chat_id;
use clanker_core::projects::load_projects;
use clanker_core::redact::redacted_excerpt;
use clanker_protocol::{AgentBridgeStartParams, AgentBridgeStatusResult, ChatsListParams};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

use crate::auth::random_hex;
use crate::remote_gateway::GatewayShared;

const MAX_REQUEST_LINE: usize = 8192;
const MAX_HEADERS: usize = 64;
const MAX_BODY: usize = 320 * 1024; // a 200 KiB patch part, JSON-escaped
const READ_TIMEOUT: Duration = Duration::from_secs(10);
const RATE_PER_MINUTE: f64 = 60.0;
const MAX_MESSAGE_CHARS: usize = 8000;
const MAX_LINE_BYTES: usize = 16 * 1024;
const OVERVIEW_EXCERPT: usize = 300;
const READ_EXCERPT: usize = 6000;
const OVERVIEW_CHATS_PER_PROJECT: usize = 12;
const OVERVIEW_MAX_CHATS: usize = 40;
const MAX_TURNS: u64 = 20;
/// How long a client may keep the tool list.
const LIST_TTL_MS: u64 = 300_000;
static TOOL_LIST: OnceLock<Value> = OnceLock::new();
const READ_BUDGET: usize = 48 * 1024;
const DEFAULT_TURNS: u64 = 3;
const MODERN_VERSION: &str = "2026-07-28";
/// Revisions that open with `initialize`, newest first.
const LEGACY_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const META_VERSION: &str = "/params/_meta/io.modelcontextprotocol~1protocolVersion";
const ERR_HEADER_MISMATCH: i64 = -32020;
const ERR_UNSUPPORTED_VERSION: i64 = -32022;
/// Tools that only read. Everything else runs one at a time.
const READ_TOOLS: [&str; 9] = [
    "clanker_overview",
    "clanker_read_chat",
    "clanker_list_files",
    "clanker_read_file",
    "clanker_search",
    "clanker_git",
    "clanker_job_status",
    "clanker_read_attachment",
    "clanker_task_get",
];

const INSTRUCTIONS: &str = "Check inbox on wake (compact mode if supported). ACK confirms receipt, not acceptance. \
Use task intent and snapshot; open only relevant evidence. For prior results use clanker_task_get or read_file \
at tasks/<id>. Reviews report a text result; edits follow returnMode. Skills are optional. \
A local job request does not start work until approved. Tasks with repo.applyOnDone are owner-approved: \
implement immediately, submit via clanker_submit_patch and mark done; Clanker applies them. Never paste patches into messages.";

/// One `agents[]` entry of `bridge.json`, written by the extension only.
#[derive(Debug, Clone)]
pub(crate) struct AgentEntry {
    pub(crate) contact_id: String,
    token_sha256: String,
    pub(crate) projects: Vec<String>,
}

#[derive(Default)]
struct AgentsCache {
    stamp: Option<(SystemTime, u64)>,
    agents: Vec<AgentEntry>,
}

struct Bucket {
    tokens: f64,
    last: Instant,
}

struct BridgeCtx {
    session_dir: PathBuf,
    shared: Arc<GatewayShared>,
    agents: Mutex<AgentsCache>,
    buckets: Mutex<HashMap<String, Bucket>>,
    /// One lock per contact: a slow call from one Dot never holds up another.
    writes: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

struct RunningBridge {
    addr: SocketAddr,
    session_dir: String,
    shutdown: Option<oneshot::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl RunningBridge {
    fn status(&self) -> AgentBridgeStatusResult {
        AgentBridgeStatusResult {
            running: true,
            port: self.addr.port(),
            url: format!("http://{}/mcp", self.addr),
        }
    }

    fn stop(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for RunningBridge {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Manages the single optional agent bridge listener inside `clankerd`.
#[derive(Default)]
pub struct AgentBridgeManager {
    active: Option<RunningBridge>,
}

impl AgentBridgeManager {
    /// Starts the bridge. Calling it again with the same session directory and either no port
    /// or the port it already listens on returns the running status unchanged.
    pub fn start(
        &mut self,
        params: &AgentBridgeStartParams,
        shared: Arc<GatewayShared>,
    ) -> Result<AgentBridgeStatusResult, String> {
        let session = Path::new(&params.session_dir);
        if !session.is_absolute() {
            return Err("sessionDir must be an absolute path".into());
        }
        let port = params.port.unwrap_or(0);
        if let Some(running) = &self.active {
            if running.session_dir == params.session_dir
                && (port == 0 || port == running.addr.port())
            {
                return Ok(running.status());
            }
        }
        self.stop();

        let ctx = Arc::new(BridgeCtx {
            session_dir: session.to_path_buf(),
            shared,
            agents: Mutex::new(AgentsCache::default()),
            buckets: Mutex::new(HashMap::new()),
            writes: Mutex::new(HashMap::new()),
        });
        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
        let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<Result<SocketAddr, String>>(1);

        let thread = std::thread::Builder::new()
            .name("clankerd-agent-bridge".into())
            .spawn(move || {
                let runtime = match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(rt) => rt,
                    Err(e) => {
                        let _ = ready_tx.send(Err(format!("failed to build Tokio runtime: {e}")));
                        return;
                    }
                };
                let bound = runtime.block_on(async move {
                    let addr = SocketAddr::new(Ipv4Addr::LOCALHOST.into(), port);
                    let listener = match TcpListener::bind(addr).await {
                        Ok(listener) => listener,
                        Err(e) => {
                            let _ = ready_tx.send(Err(format!("failed to bind {addr}: {e}")));
                            return false;
                        }
                    };
                    match listener.local_addr() {
                        Ok(local) => {
                            let _ = ready_tx.send(Ok(local));
                        }
                        Err(e) => {
                            let _ = ready_tx.send(Err(format!("failed to read local_addr: {e}")));
                            return false;
                        }
                    }
                    let delivery_ctx = Arc::clone(&ctx);
                    tokio::spawn(async move {
                        let mut state = crate::agent_bridge_events::Deliveries::default();
                        loop {
                            tokio::time::sleep(crate::agent_bridge_events::DELIVERY_TICK).await;
                            let targets = delivery_targets(&delivery_ctx);
                            if targets.is_empty() {
                                continue;
                            }
                            let dir = delivery_ctx.people_dir();
                            let mut taken = std::mem::take(&mut state);
                            state = tokio::task::spawn_blocking(move || {
                                crate::agent_bridge_events::deliver_pending(
                                    &dir, &targets, &mut taken,
                                );
                                taken
                            })
                            .await
                            .unwrap_or_default();
                        }
                    });
                    loop {
                        tokio::select! {
                            _ = &mut shutdown_rx => break,
                            accepted = listener.accept() => match accepted {
                                Ok((stream, _)) => {
                                    let ctx = Arc::clone(&ctx);
                                    tokio::spawn(async move {
                                        let _ = handle_connection(stream, ctx).await;
                                    });
                                }
                                Err(_) => tokio::time::sleep(Duration::from_millis(25)).await,
                            }
                        }
                    }
                    true
                });
                if bound {
                    runtime.shutdown_timeout(Duration::from_millis(400));
                }
            })
            .map_err(|e| format!("failed to spawn agent bridge thread: {e}"))?;

        let addr = match ready_rx.recv() {
            Ok(Ok(addr)) => addr,
            Ok(Err(err)) => {
                let _ = thread.join();
                return Err(err);
            }
            Err(_) => {
                let _ = thread.join();
                return Err("agent bridge thread exited before binding".into());
            }
        };
        let running = RunningBridge {
            addr,
            session_dir: params.session_dir.clone(),
            shutdown: Some(shutdown_tx),
            thread: Some(thread),
        };
        let status = running.status();
        self.active = Some(running);
        Ok(status)
    }

    pub fn status(&self) -> AgentBridgeStatusResult {
        self.active
            .as_ref()
            .map_or_else(AgentBridgeStatusResult::default, RunningBridge::status)
    }

    pub fn stop(&mut self) -> AgentBridgeStatusResult {
        if let Some(mut running) = self.active.take() {
            running.stop();
        }
        AgentBridgeStatusResult::default()
    }
}

// ---------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------

struct Request {
    method: String,
    path: String,
    query: String,
    host: Option<String>,
    content_type: Option<String>,
    authorization: Option<String>,
    origin: Option<String>,
    mcp: McpHeaders,
    content_length: Option<usize>,
    chunked: bool,
}

/// Headers MCP 2026-07-28 mirrors from the request body.
#[derive(Default)]
struct McpHeaders {
    version: Option<String>,
    method: Option<String>,
    name: Option<String>,
}

struct Response {
    status: u16,
    reason: &'static str,
    body: Option<Value>,
    extra_headers: &'static str,
    /// A non-JSON body (OAuth pages, form errors) with its content type.
    raw: Option<(&'static str, Vec<u8>)>,
    headers: Vec<(String, String)>,
}

impl Response {
    fn json(status: u16, reason: &'static str, body: Value) -> Self {
        Self {
            status,
            reason,
            body: Some(body),
            extra_headers: "",
            raw: None,
            headers: Vec::new(),
        }
    }

    fn error(status: u16, reason: &'static str, message: &str) -> Self {
        Self::json(status, reason, json!({ "error": message }))
    }

    fn empty(status: u16, reason: &'static str) -> Self {
        Self {
            status,
            reason,
            body: None,
            extra_headers: "",
            raw: None,
            headers: Vec::new(),
        }
    }

    fn with_header(mut self, name: &str, value: String) -> Self {
        // Header values come from our own code; still never let a newline through.
        if !value.contains(['\r', '\n']) {
            self.headers.push((name.to_owned(), value));
        }
        self
    }
}

async fn read_line_capped<R: AsyncBufReadExt + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> std::io::Result<Option<String>> {
    let mut buf = Vec::new();
    let mut limited = reader.take((max_bytes + 1) as u64);
    let n = tokio::time::timeout(READ_TIMEOUT, limited.read_until(b'\n', &mut buf))
        .await
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "header timeout"))??;
    if n == 0 {
        return Ok(None);
    }
    if buf.len() > max_bytes {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "header line exceeds limit",
        ));
    }
    Ok(Some(String::from_utf8_lossy(&buf).into_owned()))
}

async fn read_head(reader: &mut BufReader<TcpStream>) -> Result<Option<Request>, Box<Response>> {
    let too_large = || {
        Box::new(Response::error(
            431,
            "Request Header Fields Too Large",
            "headers too large",
        ))
    };
    let line = match read_line_capped(reader, MAX_REQUEST_LINE).await {
        Ok(Some(line)) => line,
        Ok(None) => return Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => return Err(too_large()),
        Err(_) => return Ok(None),
    };
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("").to_owned();
    let target = parts.next().unwrap_or("/");
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let mut req = Request {
        method,
        path: path.to_owned(),
        query: query.to_owned(),
        host: None,
        content_type: None,
        authorization: None,
        origin: None,
        mcp: McpHeaders::default(),
        content_length: None,
        chunked: false,
    };
    let mut ended = false;
    for _ in 0..MAX_HEADERS {
        let line = match read_line_capped(reader, MAX_REQUEST_LINE).await {
            Ok(Some(line)) => line,
            Ok(None) => return Ok(None),
            Err(e) if e.kind() == std::io::ErrorKind::InvalidData => return Err(too_large()),
            Err(_) => return Ok(None),
        };
        if line == "\r\n" || line == "\n" {
            ended = true;
            break;
        }
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let name = name.trim();
        let value = value.trim();
        if name.eq_ignore_ascii_case("authorization") {
            req.authorization = Some(value.to_owned());
        } else if name.eq_ignore_ascii_case("origin") {
            req.origin = Some(value.to_owned());
        } else if name.eq_ignore_ascii_case("mcp-protocol-version") {
            req.mcp.version = Some(value.to_owned());
        } else if name.eq_ignore_ascii_case("mcp-method") {
            req.mcp.method = Some(value.to_owned());
        } else if name.eq_ignore_ascii_case("mcp-name") {
            req.mcp.name = Some(value.to_owned());
        } else if name.eq_ignore_ascii_case("host") {
            req.host = Some(value.to_owned());
        } else if name.eq_ignore_ascii_case("content-type") {
            req.content_type = Some(value.to_owned());
        } else if name.eq_ignore_ascii_case("content-length") {
            req.content_length = Some(value.parse().map_err(|_| {
                Box::new(Response::error(
                    400,
                    "Bad Request",
                    "invalid content-length",
                ))
            })?);
        } else if name.eq_ignore_ascii_case("transfer-encoding")
            && value.to_ascii_lowercase().contains("chunked")
        {
            req.chunked = true;
        }
    }
    if !ended {
        return Err(too_large());
    }
    Ok(Some(req))
}

async fn write_response(stream: &mut TcpStream, res: &Response) -> std::io::Result<()> {
    let (payload, content_type) = match (&res.raw, &res.body) {
        (Some((ct, bytes)), _) => (bytes.clone(), format!("Content-Type: {ct}\r\n")),
        (None, Some(b)) => (
            serde_json::to_vec(b).unwrap_or_else(|_| b"{}".to_vec()),
            "Content-Type: application/json; charset=utf-8\r\n".to_owned(),
        ),
        (None, None) => (Vec::new(), String::new()),
    };
    let dynamic: String = res
        .headers
        .iter()
        .map(|(k, v)| format!("{k}: {v}\r\n"))
        .collect();
    let head = format!(
        "HTTP/1.1 {} {}\r\n{content_type}Content-Length: {}\r\n{}{dynamic}\
         X-Content-Type-Options: nosniff\r\n\
         X-Frame-Options: DENY\r\n\
         Referrer-Policy: no-referrer\r\n\
         Cache-Control: no-store\r\n\
         Connection: close\r\n\r\n",
        res.status,
        res.reason,
        payload.len(),
        res.extra_headers,
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(&payload).await?;
    stream.flush().await
}

async fn handle_connection(stream: TcpStream, ctx: Arc<BridgeCtx>) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream);
    let res = match read_head(&mut reader).await {
        Ok(Some(req)) => route(req, &mut reader, &ctx).await,
        Ok(None) => return Ok(()),
        Err(res) => *res,
    };
    let mut stream = reader.into_inner();
    write_response(&mut stream, &res).await?;
    // Closing with unread request bytes makes the kernel send RST, and the client loses the
    // response (413, 401…). Half-close, then drain a bounded amount before dropping.
    let _ = stream.shutdown().await;
    let mut sink = [0u8; 8192];
    let mut drained = 0usize;
    while drained < 4 * MAX_BODY {
        match tokio::time::timeout(Duration::from_millis(500), stream.read(&mut sink)).await {
            Ok(Ok(n)) if n > 0 => drained += n,
            _ => break,
        }
    }
    Ok(())
}

/// `/mcp` → `Some(None)`, `/mcp/<token>` → `Some(Some(token))`, anything else → `None`.
fn mcp_path_token(path: &str) -> Option<Option<String>> {
    if path == "/mcp" || path == "/mcp/" {
        return Some(None);
    }
    let rest = path.strip_prefix("/mcp/")?;
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    Some(Some(percent_decode(rest)))
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(val) =
                u8::from_str_radix(std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or(""), 16)
            {
                out.push(val);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

async fn route(req: Request, reader: &mut BufReader<TcpStream>, ctx: &Arc<BridgeCtx>) -> Response {
    if req.method == "OPTIONS" {
        return Response::empty(204, "No Content");
    }
    if req.path == "/health" {
        return if req.method == "GET" {
            Response::json(200, "OK", json!({ "ok": true }))
        } else {
            method_not_allowed("Allow: GET\r\n")
        };
    }
    if req.path.starts_with("/.well-known/") || req.path.starts_with("/oauth/") {
        return route_oauth(&req, reader, ctx).await;
    }
    let Some(path_token) = mcp_path_token(&req.path) else {
        return Response::error(404, "Not Found", "not found");
    };
    if req.method != "POST" {
        return method_not_allowed("Allow: POST\r\n");
    }
    if !req.origin.as_deref().is_none_or(origin_allowed) {
        return Response::error(403, "Forbidden", "origin not allowed");
    }
    let bearer = req
        .authorization
        .as_deref()
        .and_then(|h| {
            h.get(..7)
                .filter(|p| p.eq_ignore_ascii_case("bearer "))
                .map(|_| h[7..].trim())
        })
        .map(ToOwned::to_owned);
    let supplied = path_token.or(bearer).unwrap_or_default();
    let agent = ctx.authenticate(&supplied).or_else(|| {
        // An OAuth access token names a contact; the contact must still be connected in bridge.json.
        let contact =
            crate::agent_bridge_oauth::authenticate_access_token(&ctx.people_dir(), &supplied)?;
        ctx.agents().into_iter().find(|a| a.contact_id == contact)
    });
    let Some(agent) = agent else {
        return Response::error(401, "Unauthorized", "unauthorized").with_header(
            "WWW-Authenticate",
            crate::agent_bridge_oauth::www_authenticate(&issuer_of(&req)),
        );
    };
    if !ctx.allow_request(&agent.contact_id) {
        return Response::error(429, "Too Many Requests", "rate limited");
    }
    if req.chunked {
        return Response::error(411, "Length Required", "content-length required");
    }
    let len = req.content_length.unwrap_or(0);
    if len > MAX_BODY {
        return Response::error(413, "Payload Too Large", "body too large");
    }
    let mut body = vec![0u8; len];
    match tokio::time::timeout(READ_TIMEOUT, reader.read_exact(&mut body)).await {
        Ok(Ok(_)) => {}
        _ => return Response::error(400, "Bad Request", "incomplete body"),
    }
    let Ok(parsed) = serde_json::from_slice::<Value>(&body) else {
        return Response::json(
            400,
            "Bad Request",
            rpc_error(Value::Null, -32700, "Parse error"),
        );
    };
    let ctx = Arc::clone(ctx);
    tokio::task::spawn_blocking(move || answer(&ctx, &agent, &req.mcp, parsed))
        .await
        .unwrap_or_else(|_| {
            let body = rpc_error(Value::Null, -32603, "Internal error");
            Response::json(500, "Internal Server Error", body)
        })
}

/// Browsers send `Origin`; other clients do not. Only ChatGPT's pages and this computer may call the endpoint, so
/// a website that points its own name at 127.0.0.1 cannot.
fn origin_allowed(origin: &str) -> bool {
    let Some((scheme, rest)) = origin.split_once("://") else {
        return false;
    };
    let (host, port) = match rest.strip_prefix('[').and_then(|v6| v6.split_once(']')) {
        Some((v6, _)) if v6 != "::1" => return false,
        Some((v6, "")) => (v6, None),
        Some((v6, after)) => (v6, Some(after.strip_prefix(':').unwrap_or("?"))),
        None => match rest.split_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (rest, None),
        },
    };
    // An origin is scheme, host and port only. Paths, user names and the like never match.
    let host_chars = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':');
    if !matches!(scheme, "http" | "https")
        || !host.chars().all(host_chars)
        || port.is_some_and(|p| p.parse::<u16>().is_err())
    {
        return false;
    }
    let within = |domain: &str| {
        host.strip_suffix(domain)
            .is_some_and(|sub| sub.is_empty() || sub.ends_with('.'))
    };
    matches!(host, "127.0.0.1" | "localhost" | "::1")
        || (scheme == "https" && (within("chatgpt.com") || within("openai.com")))
}

fn unsupported_version(id: Value, requested: &str) -> Value {
    let mut supported = vec![MODERN_VERSION];
    supported.extend(LEGACY_VERSIONS);
    let mut err = rpc_error(id, ERR_UNSUPPORTED_VERSION, "Unsupported protocol version");
    err["error"]["data"] = json!({ "supported": supported, "requested": requested });
    err
}

/// One POST body. A request that names its version in `_meta` or the header as 2026-07-28 is served by that
/// revision's rules; everything else by the `initialize` revisions.
fn answer(ctx: &BridgeCtx, agent: &AgentEntry, headers: &McpHeaders, body: Value) -> Response {
    let bad = |body: Value| Response::json(400, "Bad Request", body);
    let id = body.get("id").cloned().unwrap_or(Value::Null);
    let in_body = body
        .pointer(META_VERSION)
        .and_then(Value::as_str)
        .map(str::to_owned);
    let in_header = headers.version.as_deref();
    if let Some(version) = in_body.as_deref().or(in_header) {
        // An `initialize` negotiates in its params; a header sent along with it decides nothing.
        let negotiating = in_body.is_none() && body["method"] == "initialize";
        if !negotiating && version != MODERN_VERSION && !LEGACY_VERSIONS.contains(&version) {
            return bad(unsupported_version(id, version));
        }
    }
    if in_body.is_some() || in_header == Some(MODERN_VERSION) {
        return answer_modern(ctx, agent, headers, in_body.as_deref(), body);
    }
    let reply = match body {
        Value::Array(items) if !items.is_empty() => {
            let replies: Vec<Value> = items
                .into_iter()
                .filter_map(|item| handle_rpc(ctx, agent, item))
                .collect();
            (!replies.is_empty()).then_some(Value::Array(replies))
        }
        Value::Array(_) => Some(rpc_error(Value::Null, -32600, "Invalid Request")),
        single => handle_rpc(ctx, agent, single),
    };
    match reply {
        Some(body) => Response::json(200, "OK", body),
        None => Response::empty(202, "Accepted"),
    }
}

fn answer_modern(
    ctx: &BridgeCtx,
    agent: &AgentEntry,
    headers: &McpHeaders,
    version: Option<&str>,
    body: Value,
) -> Response {
    let bad = |body: Value| Response::json(400, "Bad Request", body);
    let id = body.get("id").cloned().unwrap_or(Value::Null);
    let Some(method) = body
        .get("method")
        .and_then(Value::as_str)
        .map(str::to_owned)
    else {
        if body.get("result").is_some() || body.get("error").is_some() {
            return Response::empty(202, "Accepted");
        }
        return bad(rpc_error(id, -32600, "Invalid Request"));
    };
    let named = body.pointer("/params/name").and_then(Value::as_str);
    let mismatch = if version != Some(MODERN_VERSION) || headers.version.as_deref() != version {
        Some("MCP-Protocol-Version and _meta protocolVersion must both be 2026-07-28")
    } else if headers.method.as_deref() != Some(method.as_str()) {
        Some("Mcp-Method does not match the body")
    } else if method == "tools/call" && headers.name.as_deref() != named {
        Some("Mcp-Name does not match the body")
    } else {
        None
    };
    if let Some(what) = mismatch {
        return bad(rpc_error(
            id,
            ERR_HEADER_MISMATCH,
            &format!("Header mismatch: {what}"),
        ));
    }
    // `initialize` and `ping` belong to the older revisions.
    let reply = if matches!(method.as_str(), "initialize" | "ping") {
        Some(rpc_error(id, -32601, "Method not found"))
    } else {
        handle_rpc(ctx, agent, body)
    };
    let Some(mut reply) = reply else {
        return Response::empty(202, "Accepted");
    };
    if reply["error"]["code"] == -32601 {
        return Response::json(404, "Not Found", reply);
    }
    if let Some(result) = reply.get_mut("result").and_then(Value::as_object_mut) {
        result.insert("resultType".into(), json!("complete"));
        result.insert(
            "_meta".into(),
            json!({ "io.modelcontextprotocol/serverInfo": server_info() }),
        );
        if method == "tools/list" {
            result.insert("ttlMs".into(), json!(LIST_TTL_MS));
            result.insert("cacheScope".into(), json!("private"));
        }
    }
    Response::json(200, "OK", reply)
}

fn server_info() -> Value {
    json!({ "name": "clanker-bridge", "title": "Clanker Controller", "version": env!("CARGO_PKG_VERSION") })
}

/// `https://<Host>` as the public issuer (the tunnel terminates TLS), `http://` for loopback.
fn issuer_of(req: &Request) -> String {
    let host: String = req
        .host
        .as_deref()
        .unwrap_or("127.0.0.1")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || ".-:[]".contains(*c))
        .take(255)
        .collect();
    let local =
        host.starts_with("127.0.0.1") || host.starts_with("localhost") || host.starts_with("[::1]");
    format!("{}://{host}", if local { "http" } else { "https" })
}

const MAX_OAUTH_BODY: usize = 16 * 1024;

async fn route_oauth(
    req: &Request,
    reader: &mut BufReader<TcpStream>,
    ctx: &BridgeCtx,
) -> Response {
    if !ctx.allow_request("oauth") {
        return Response::error(429, "Too Many Requests", "rate limited");
    }
    let mut body = Vec::new();
    if req.method == "POST" {
        if req.chunked {
            return Response::error(411, "Length Required", "content-length required");
        }
        let len = req.content_length.unwrap_or(0);
        if len > MAX_OAUTH_BODY {
            return Response::error(413, "Payload Too Large", "body too large");
        }
        body = vec![0u8; len];
        match tokio::time::timeout(READ_TIMEOUT, reader.read_exact(&mut body)).await {
            Ok(Ok(_)) => {}
            _ => return Response::error(400, "Bad Request", "incomplete body"),
        }
    }
    let oreq = crate::agent_bridge_oauth::OAuthRequest {
        method: &req.method,
        path: &req.path,
        query: &req.query,
        body: &body,
        content_type: req.content_type.as_deref(),
    };
    let Some(out) = crate::agent_bridge_oauth::handle(&oreq, &ctx.people_dir(), &issuer_of(req))
    else {
        return Response::error(404, "Not Found", "not found");
    };
    let mut res = Response {
        status: out.status,
        reason: out.reason,
        body: None,
        extra_headers: "",
        raw: Some((out.content_type, out.body)),
        headers: Vec::new(),
    };
    if let Some(location) = out.location {
        res = res.with_header("Location", location);
    }
    for (k, v) in out.extra_headers {
        if !k.eq_ignore_ascii_case("cache-control") && !k.eq_ignore_ascii_case("content-type") {
            res = res.with_header(&k, v);
        }
    }
    res
}

fn method_not_allowed(allow: &'static str) -> Response {
    Response {
        extra_headers: allow,
        ..Response::error(405, "Method Not Allowed", "method not allowed")
    }
}

// ---------------------------------------------------------------------------------------------
// Auth, rate limit
// ---------------------------------------------------------------------------------------------

impl BridgeCtx {
    fn write_lock(&self, contact_id: &str) -> Arc<Mutex<()>> {
        let mut locks = self
            .writes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Arc::clone(locks.entry(contact_id.to_owned()).or_default())
    }

    fn people_dir(&self) -> PathBuf {
        self.session_dir.join("people")
    }

    fn agents(&self) -> Vec<AgentEntry> {
        let file = self.people_dir().join("bridge.json");
        let mut cache = self
            .agents
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let stamp = fs::metadata(&file)
            .ok()
            .and_then(|m| Some((m.modified().ok()?, m.len())));
        if stamp != cache.stamp || stamp.is_none() {
            let reloaded = stamp.map(|_| read_bridge(&file)).unwrap_or_default();
            if stamp != cache.stamp {
                // A contact disconnected in People loses its OAuth grants and event subscriptions with it.
                let keep: Vec<String> = reloaded.iter().map(|a| a.contact_id.clone()).collect();
                let people = self.people_dir();
                crate::agent_bridge_oauth::retain_contacts(&people, &keep);
                crate::agent_bridge_events::retain_contacts(&people, &keep);
            }
            cache.agents = reloaded;
            cache.stamp = stamp;
        }
        cache.agents.clone()
    }

    fn authenticate(&self, token: &str) -> Option<AgentEntry> {
        let token = token.trim();
        if token.len() < 16 {
            // Still walk the table so a short guess costs the same as a long one.
            let _ = self.agents();
            return None;
        }
        let digest = hex(&Sha256::digest(token.as_bytes()));
        let mut found = None;
        for agent in self.agents() {
            let a = agent.token_sha256.to_ascii_lowercase();
            let equal =
                a.len() == digest.len() && bool::from(a.as_bytes().ct_eq(digest.as_bytes()));
            if equal && found.is_none() {
                found = Some(agent);
            }
        }
        found
    }

    fn allow_request(&self, contact_id: &str) -> bool {
        let mut buckets = self
            .buckets
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let now = Instant::now();
        let bucket = buckets.entry(contact_id.to_owned()).or_insert(Bucket {
            tokens: RATE_PER_MINUTE,
            last: now,
        });
        let refill = now.duration_since(bucket.last).as_secs_f64() * RATE_PER_MINUTE / 60.0;
        bucket.tokens = (bucket.tokens + refill).min(RATE_PER_MINUTE);
        bucket.last = now;
        if bucket.tokens >= 1.0 {
            bucket.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

pub(crate) fn read_bridge(file: &Path) -> Vec<AgentEntry> {
    let Ok(text) = fs::read_to_string(file) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return Vec::new();
    };
    value
        .get("agents")
        .and_then(Value::as_array)
        .map(|agents| {
            agents
                .iter()
                .filter_map(|a| {
                    let contact_id = a.get("contactId")?.as_str()?.to_owned();
                    let token_sha256 = a.get("tokenSha256")?.as_str()?.to_owned();
                    if !is_valid_contact_id(&contact_id) || token_sha256.len() != 64 {
                        return None;
                    }
                    let projects = a
                        .get("projects")
                        .and_then(Value::as_array)
                        .map(|p| {
                            p.iter()
                                .filter_map(Value::as_str)
                                .map(ToOwned::to_owned)
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(AgentEntry {
                        contact_id,
                        token_sha256,
                        projects,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn is_valid_contact_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        })
}

// ---------------------------------------------------------------------------------------------
// JSON-RPC / MCP
// ---------------------------------------------------------------------------------------------

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn rpc_result(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

/// Returns `None` for notifications (no `id`), which get HTTP 202.
fn handle_rpc(ctx: &BridgeCtx, agent: &AgentEntry, msg: Value) -> Option<Value> {
    let Value::Object(obj) = msg else {
        return Some(rpc_error(Value::Null, -32600, "Invalid Request"));
    };
    let id = obj.get("id").cloned();
    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        // A response from the client (to a request we never sent) needs no answer.
        if obj.contains_key("result") || obj.contains_key("error") {
            return None;
        }
        return id.map(|id| rpc_error(id, -32600, "Invalid Request"));
    };
    let id = id?;
    let params = obj.get("params").cloned().unwrap_or(Value::Null);
    Some(match method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("");
            let version = LEGACY_VERSIONS
                .iter()
                .find(|v| **v == requested)
                .copied()
                .unwrap_or(LEGACY_VERSIONS[0]);
            rpc_result(
                id,
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": {}, "events": {} },
                    "serverInfo": server_info(),
                    "instructions": INSTRUCTIONS,
                }),
            )
        }
        "server/discover" => {
            let mut versions = vec![MODERN_VERSION];
            versions.extend(LEGACY_VERSIONS);
            rpc_result(
                id,
                json!({
                    "supportedVersions": versions,
                    "capabilities": { "tools": {}, "events": {} },
                    "instructions": INSTRUCTIONS,
                    "resultType": "complete",
                    "ttlMs": LIST_TTL_MS,
                    "cacheScope": "private",
                    "_meta": { "io.modelcontextprotocol/serverInfo": server_info() },
                }),
            )
        }
        "ping" => rpc_result(id, json!({})),
        "events/list" => rpc_result(id, crate::agent_bridge_events::list()),
        "events/subscribe" => {
            match crate::agent_bridge_events::subscribe(
                &ctx.people_dir(),
                &agent.contact_id,
                &params,
            ) {
                Ok(result) => rpc_result(id, result),
                Err(f) => {
                    let mut err = rpc_error(id, f.code, &f.message);
                    if let Some(data) = f.data {
                        err["error"]["data"] = data;
                    }
                    err
                }
            }
        }
        "events/unsubscribe" => rpc_result(
            id,
            crate::agent_bridge_events::unsubscribe(&ctx.people_dir(), &agent.contact_id, &params),
        ),
        "tools/list" => rpc_result(id, json!({ "tools": tool_definitions() })),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .filter(|a| !a.is_null())
                .cloned()
                .unwrap_or_else(|| json!({}));
            if let Some(issue) = argument_issue(name, &args) {
                return Some(rpc_result(id, tool_result(Err(issue))));
            }
            let contact = ctx.write_lock(&agent.contact_id);
            let mut write = (!READ_TOOLS.contains(&name)).then(|| {
                contact
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
            });
            let outcome = match name {
                "clanker_overview" => Ok(tool_overview(ctx, agent)),
                "clanker_read_chat" => tool_read_chat(ctx, agent, &args),
                "clanker_send_message" => tool_send_message(ctx, agent, &args),
                "clanker_check_messages" => crate::agent_bridge_work::check(
                    &ctx.people_dir(),
                    &agent.contact_id,
                    &visible_ids(ctx, agent),
                    &args,
                ),
                "clanker_task_get" => task_get(ctx, agent, &args, None),
                "clanker_read_file" if task_alias(&args).is_some() => {
                    let task_id = task_alias(&args).unwrap_or_default();
                    task_get(ctx, agent, &args, Some(task_id))
                }
                "clanker_read_file" if attachment_alias(&args).is_some() => {
                    let outcome = read_attachment_via_file_alias(ctx, agent, &args);
                    return Some(rpc_result(id, tool_result_media(outcome)));
                }
                "clanker_list_files" | "clanker_read_file" | "clanker_search" | "clanker_git" => {
                    tool_project_files(ctx, agent, name, &args)
                }
                "clanker_ack" => crate::agent_bridge_work::ack(
                    &ctx.people_dir(),
                    &agent.contact_id,
                    &visible_ids(ctx, agent),
                    &args,
                ),
                "clanker_react_message" => crate::agent_bridge_work::react_message(
                    &ctx.people_dir(),
                    &agent.contact_id,
                    &visible_ids(ctx, agent),
                    &args,
                ),
                "clanker_task_update" => {
                    let mut res = crate::agent_bridge_work::task_update(
                        &ctx.people_dir(),
                        &agent.contact_id,
                        &visible_ids(ctx, agent),
                        &args,
                    );
                    if let Ok(ref mut val) = res {
                        if args.get("status").and_then(Value::as_str) == Some("done")
                            && val.get("stale").and_then(Value::as_bool) != Some(true)
                            && val.get("duplicate").and_then(Value::as_bool) != Some(true)
                        {
                            if let Some(tid) = args.get("taskId").and_then(Value::as_str) {
                                let events = read_events(&ctx.people_dir(), &agent.contact_id);
                                let is_batch = crate::agent_bridge_work::find_task(&events, tid)
                                    .and_then(|t| t.get("batchId"))
                                    .and_then(Value::as_str)
                                    .is_some_and(|s| !s.is_empty());
                                let has_code = args.pointer("/result/commitSha").is_some()
                                    || events
                                        .iter()
                                        .any(|e| e["type"] == "task-patch" && e["taskId"] == tid);
                                if is_batch && has_code {
                                    // Landing runs Git under its own repository lock; this Dot may poll meanwhile.
                                    drop(write.take());
                                    match crate::dots_batch::land_task(
                                        &ctx.session_dir,
                                        &agent.contact_id,
                                        tid,
                                    ) {
                                        Ok(receipt) => {
                                            val["landing"] = json!({
                                                "applied": receipt["applied"] == true,
                                                "reviewBranch": receipt["branch"],
                                                "needsReview": receipt["applied"] != true
                                            });
                                        }
                                        Err(_) => {
                                            val["landing"] =
                                                json!({"failed": true, "needsReview": true})
                                        }
                                    }
                                }
                            }
                        }
                    }
                    res
                }
                "clanker_submit_patch" => crate::agent_bridge_work::submit_patch(
                    &ctx.people_dir(),
                    &agent.contact_id,
                    &visible_ids(ctx, agent),
                    &args,
                ),
                "clanker_request_local_job" => crate::agent_bridge_work::request_local_job(
                    &ctx.people_dir(),
                    &agent.contact_id,
                    &visible_ids(ctx, agent),
                    &args,
                ),
                "clanker_job_status" => crate::agent_bridge_work::job_status(
                    &ctx.people_dir(),
                    &agent.contact_id,
                    &visible_ids(ctx, agent),
                    &args,
                ),
                "clanker_read_attachment" => {
                    let outcome = crate::agent_bridge_work::read_attachment(
                        &ctx.people_dir(),
                        &agent.contact_id,
                        &visible_ids(ctx, agent),
                        &args,
                    );
                    return Some(rpc_result(id, tool_result_media(outcome)));
                }
                _ => return Some(rpc_error(id, -32602, &format!("Unknown tool: {name}"))),
            };
            rpc_result(id, tool_result(outcome))
        }
        _ => rpc_error(id, -32601, "Method not found"),
    })
}

/// Checks the arguments a tool declares: required ones are there, and each has the declared type. An agent with an
/// older cached tool list may still send a field that is gone, so unknown fields are ignored.
fn argument_issue(name: &str, args: &Value) -> Option<String> {
    let Some(given) = args.as_object() else {
        return Some("\"arguments\" must be an object.".into());
    };
    let tools = TOOL_LIST.get_or_init(tool_definitions);
    let tool = tools.as_array()?.iter().find(|t| t["name"] == name)?;
    let schema = &tool["inputSchema"];
    for (key, rule) in schema["properties"].as_object()? {
        let value = given.get(key).filter(|v| !v.is_null());
        let Some(value) = value else {
            let required = schema["required"]
                .as_array()
                .is_some_and(|r| r.contains(&json!(key)));
            // Older tool lists read attachments through this path without naming a project.
            let aliased = name == "clanker_read_file" && attachment_alias(args).is_some();
            if required && !aliased {
                return Some(format!("\"{key}\" is required."));
            }
            continue;
        };
        let fits = match rule["type"].as_str() {
            Some("string") => value.is_string(),
            Some("integer") => value.is_i64() || value.is_u64(),
            Some("number") => value.is_number(),
            Some("boolean") => value.is_boolean(),
            Some("array") => value.is_array(),
            Some("object") => value.is_object(),
            _ => true,
        };
        if !fits {
            let kind = rule["type"].as_str().unwrap_or_default();
            return Some(format!("\"{key}\" must be of type {kind}."));
        }
    }
    None
}

fn task_alias(args: &Value) -> Option<&str> {
    args["path"]
        .as_str()?
        .trim()
        .strip_prefix("tasks/")
        .filter(|id| crate::agent_bridge_work::is_valid_task_id(id))
}

fn task_get(
    ctx: &BridgeCtx,
    agent: &AgentEntry,
    args: &Value,
    alias: Option<&str>,
) -> Result<Value, String> {
    let task_id = alias
        .or_else(|| args["taskId"].as_str())
        .unwrap_or_default();
    let project = args["projectId"].as_str();
    if alias.is_some() && project.is_none() {
        return Err("projectId is required.".into());
    }
    crate::agent_bridge_work::task_get(
        &ctx.people_dir(),
        &agent.contact_id,
        &visible_ids(ctx, agent),
        task_id,
        project,
    )
}

fn tool_result(outcome: Result<Value, String>) -> Value {
    match outcome {
        Ok(data) => json!({
            "content": [{
                "type": "text",
                "text": serde_json::to_string_pretty(&data).unwrap_or_default(),
            }],
            "structuredContent": data,
        }),
        Err(message) => json!({
            "content": [{ "type": "text", "text": message }],
            "isError": true,
        }),
    }
}

/// `clanker_read_file` with `path: "attachments/<attachmentId>"`. Connector clients (ChatGPT) cache the
/// tool list from their last manual refresh, so an agent connected before `clanker_read_attachment`
/// existed cannot call it; this alias reaches the same reader, with the same authorization, through a
/// tool every connection has. `startLine` is the 1-based byte position; the reply's `nextStartLine`
/// continues paging the way `clanker_read_file` always has.
fn attachment_alias(args: &Value) -> Option<&str> {
    let path = args
        .get("path")
        .and_then(Value::as_str)?
        .trim()
        .trim_start_matches('/');
    path.strip_prefix("attachments/")
        .map(|id| id.trim_end_matches('/'))
}

fn read_attachment_via_file_alias(
    ctx: &BridgeCtx,
    agent: &AgentEntry,
    args: &Value,
) -> Result<(Value, Option<(String, String)>), String> {
    let att_id = attachment_alias(args).unwrap_or_default();
    let offset = args
        .get("startLine")
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .saturating_sub(1);
    let (mut data, image) = crate::agent_bridge_work::read_attachment(
        &ctx.people_dir(),
        &agent.contact_id,
        &visible_ids(ctx, agent),
        &json!({ "attachmentId": att_id, "offset": offset, "projectId": args.get("projectId") }),
    )?;
    if let Some(next) = data.get("nextOffset").and_then(Value::as_u64) {
        data["nextStartLine"] = json!(next + 1);
    }
    data["via"] = json!("clanker_read_file alias for clanker_read_attachment");
    Ok((data, image))
}

fn tool_result_media(outcome: Result<(Value, Option<(String, String)>), String>) -> Value {
    match outcome {
        Ok((data, image)) => {
            let mut content = vec![json!({
                "type": "text",
                "text": serde_json::to_string_pretty(&data).unwrap_or_default(),
            })];
            if let Some((mime, b64)) = image {
                content.push(json!({
                    "type": "image",
                    "data": b64,
                    "mimeType": mime,
                }));
            }
            json!({
                "content": content,
                "structuredContent": data,
            })
        }
        Err(message) => json!({
            "content": [{ "type": "text", "text": message }],
            "isError": true,
        }),
    }
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "clanker_overview",
            "title": "Clanker overview",
            "description": "List the projects you may see in the developer's Clanker coding harness and their recent chats: title, coding agent, whether it is running, last activity, and short redacted excerpts of the last prompt and reply.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_read_chat",
            "title": "Read a Clanker chat",
            "description": "Read turns (the developer's prompt and the agent's reply, redacted, each at most 6000 characters) of one chat from clanker_overview, newest last. Page back with beforeTurn = nextBeforeTurn.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "chatId": { "type": "string", "description": "Chat id from clanker_overview." },
                    "turns": { "type": "integer", "minimum": 1, "maximum": MAX_TURNS, "description": "How many turns to return (default 3, max 20; fewer when they are long)." },
                    "beforeTurn": { "type": "integer", "minimum": 0, "description": "Return turns before this index (from nextBeforeTurn). Omit for the latest." },
                },
                "required": ["chatId"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_list_files",
            "title": "List project files",
            "description": "List the files of a project you may see (git-tracked and new files; ignored files and secrets such as .env or keys are never shown). Filter by a folder path or a glob like src/**/*.rs; page with cursor.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "projectId": { "type": "string" },
                    "path": { "type": "string", "description": "Folder prefix, e.g. extensions/chat/lib" },
                    "glob": { "type": "string" },
                    "cursor": { "type": "integer", "minimum": 0 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 500 },
                },
                "required": ["projectId"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_read_file",
            "title": "Read a project file",
            "description": "Read redacted, numbered text. Compact first page. Continue with startLine = nextStartLine or set maxLines for up to 32 KiB. For clippedLine retry with expand. Path \"attachments/<attachmentId>\" reads an attachment; \"tasks/<taskId>\" reads a scoped task checkpoint.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "projectId": { "type": "string" },
                    "path": { "type": "string" },
                    "startLine": { "type": "integer", "minimum": 1 },
                    "maxLines": { "type": "integer", "minimum": 1, "maximum": 2000 },
                },
                "required": ["projectId", "path"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_search",
            "title": "Search a project",
            "description": "Search project text by case-insensitive substring, or regular expression with regex true. Optional glob. Compact first page. Continue with cursor = nextCursor or set maxMatches for up to 32 KiB.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "projectId": { "type": "string" },
                    "query": { "type": "string", "maxLength": 200 },
                    "regex": { "type": "boolean" },
                    "glob": { "type": "string" },
                    "maxMatches": { "type": "integer", "minimum": 1, "maximum": 200 },
                    "cursor": { "type": "integer", "minimum": 0 },
                },
                "required": ["projectId", "query"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_git",
            "title": "Read project git state",
            "description": "Read-only git for a project you may see: status (branch, ahead/behind, changed files), log, show (a commit), diff (working tree against a revision, uncommitted work included), branches. Output is paged with cursor.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "projectId": { "type": "string" },
                    "mode": { "type": "string", "enum": ["status", "log", "show", "diff", "branches"] },
                    "rev": { "type": "string" },
                    "path": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200 },
                    "cursor": { "type": "integer", "minimum": 0 },
                },
                "required": ["projectId", "mode"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_send_message",
            "title": "Send a message to the developer",
            "description": "Leave a message or task for the developer in Clanker (at most 8000 characters). Nothing runs automatically: the developer reads it and decides whether to send it to a chat.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": { "type": "string", "maxLength": MAX_MESSAGE_CHARS, "description": "The message." },
                    "projectId": { "type": "string", "description": "Optional project id from clanker_overview this message is about." },
                    "chatId": { "type": "string", "description": "Optional chat id from clanker_overview this message is about." },
                },
                "required": ["text"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false },
        },
        {
            "name": "clanker_check_messages",
            "title": "Check Clanker for work and messages",
            "description": "Fetch unacknowledged items (repeat until ACK). Compact mode returns one copy of each item and changed receipts since the supplied cursor, or recent receipts on first use.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "compact": { "type": "boolean" },
                    "receiptCursor": { "type": "string", "description": "In compact mode, pass the receiptCursor returned by the previous successful poll." }
                },
                "additionalProperties": false
            },
            // Its only trace is the "delivered" mark in the developer's UI. Marked read-only on purpose: an
            // unattended Dot polls this, and ChatGPT may hold back tools that write.
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_ack",
            "title": "Acknowledge Clanker items",
            "description": "Confirm that you durably recorded items from clanker_check_messages, so they are not returned again. Receipt only, not acceptance or work started.",
            "inputSchema": {
                "type": "object",
                "properties": { "eventIds": { "type": "array", "items": { "type": "string" }, "minItems": 1, "maxItems": crate::agent_bridge_work::MAX_ACK_IDS } },
                "required": ["eventIds"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_react_message",
            "title": "React to a Clanker message with an emoji",
            "description": "Add or remove a single emoji reaction (e.g. 👍, 👀, ✅, ❤️) on a message or task in your Clanker thread. Shown inline in the developer's People panel (and on the chat prompt for tasks) as a lightweight reaction, not an approval.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "eventId": { "type": "string", "description": "Message eventId (or taskId) from clanker_check_messages or clanker_send_message." },
                    "emoji": { "type": "string", "description": "A single emoji, e.g. \"👍\"." },
                    "remove": { "type": "boolean", "description": "Set true to remove your reaction." },
                },
                "required": ["eventId", "emoji"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_task_update",
            "title": "Report task progress or result",
            "description": "Report status for a task from clanker_check_messages. It appears live in the developer's Clanker chat. Use working for progress and blocked when you need the developer. For text-only results, report done with result.summary and checks. For edits, use the requested branch and commit or upload the patch before done. updateId makes retries safe; seq (increasing per task) makes a late update stale. Once done, failed or cancelled, the task is final and later updates return stale.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": { "type": "string" },
                    "updateId": { "type": "string", "maxLength": 64, "description": "Unique per update; a repeated updateId is ignored." },
                    "seq": { "type": "integer", "minimum": 1, "description": "Your per-task update counter; an update with a seq at or below the last one is stale." },
                    "status": { "type": "string", "enum": ["acknowledged", "working", "blocked", "done", "failed", "cancelled"] },
                    "text": { "type": "string", "maxLength": 8000, "description": "What happened, in Markdown." },
                    "result": {
                        "type": "object",
                        "properties": {
                            "branch": { "type": "string" },
                            "commitSha": { "type": "string" },
                            "changedPaths": { "type": "array", "items": { "type": "string" } },
                            "tests": { "type": "string", "description": "Checks you ran and their outcome." },
                            "blockers": { "type": "string" },
                            "summary": { "type": "string" },
                            "decisions": { "type": "string" },
                            "openQuestions": { "type": "string" },
                        },
                        "additionalProperties": false,
                    },
                },
                "required": ["taskId", "status"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false },
        },
        {
            "name": "clanker_submit_patch",
            "title": "Upload a patch for a task",
            "description": "For repositories you cannot push to: upload `git diff --binary` or `git format-patch` output against the task snapshot (baseSha plus any baseDeltaAttachmentId, excluding that delta from your patch), in parts of at most 200 KB (part 1..parts; sha256 of the joined text on any part). Then call clanker_task_update with status done. Clanker records a review worktree and can automatically apply clean changes in full access.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "taskId": { "type": "string" },
                    "part": { "type": "integer", "minimum": 1 },
                    "parts": { "type": "integer", "minimum": 1 },
                    "data": { "type": "string" },
                    "sha256": { "type": "string" },
                },
                "required": ["taskId", "data"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_request_local_job",
            "title": "Request a guarded local coding job",
            "description": "When read-only Clanker tools cannot fulfill a request, queue a structured approval card in the developer's People inbox. Idempotent on requestId. Never starts a local agent or spends usage automatically: the developer must explicitly click Approve & Run (with exact requested provider/model and budget/runtime cap, fail-closed, no silent fallback).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "requestId": { "type": "string", "minLength": 4, "maxLength": 64, "description": "Unique idempotency key for this request." },
                    "projectId": { "type": "string", "description": "Granted project id from clanker_overview." },
                    "summary": { "type": "string", "maxLength": 200, "description": "Short 1-line title shown on the approval card." },
                    "prompt": { "type": "string", "maxLength": 8000, "description": "Exact task instructions to run if approved." },
                    "provider": { "type": "string", "enum": ["claude", "gemini", "codex", "copilot", "grok"], "description": "Optional exact local provider (no silent substitution)." },
                    "model": { "type": "string", "maxLength": 80, "description": "Optional exact model id (fail-closed if unavailable)." },
                    "maxRuntimeSec": { "type": "integer", "minimum": 30, "maximum": 3600, "description": "Runtime cap in seconds (default 300)." },
                    "maxBudgetUsd": { "type": "number", "minimum": 0.01, "maximum": 50, "description": "Optional spend cap in USD." },
                    "worktree": { "type": "boolean", "description": "If true, isolate edits in a git worktree." },
                    "toolScope": { "type": "string", "enum": ["readonly", "edit", "full"], "description": "Requested tool scope (default readonly)." },
                },
                "required": ["requestId", "projectId", "summary", "prompt"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_job_status",
            "title": "Check local job receipts",
            "description": "Read correlated receipts (pending_approval, accepted, started, finished, failed, cancelled, declined), exact modelUsed, budgetSpend (or unknown), and artifactRef for jobs requested via clanker_request_local_job.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "jobId": { "type": "string" },
                    "requestId": { "type": "string" },
                },
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_read_attachment",
            "title": "Read a message or task attachment",
            "description": "Read a photo, file, skill, or base-delta patch attached to a message or task returned by clanker_check_messages. Images return as native MCP image content; text/patches support chunked reads via offset and maxBytes.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "attachmentId": { "type": "string", "description": "Attachment id from clanker_check_messages." },
                    "offset": { "type": "integer", "minimum": 0, "description": "Byte offset for paging large text or base-delta attachments." },
                    "maxBytes": { "type": "integer", "minimum": 1, "maximum": 200000, "description": "Maximum bytes to return per chunk (default 64 KiB, or 200 KiB for base-patch)." },
                },
                "required": ["attachmentId"],
                "additionalProperties": false,
            },
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
        },
        {
            "name": "clanker_task_get",
            "title": "Read a task checkpoint",
            "description": "Read a task's short outcome, checks, decisions, open questions, snapshot, landing and evidence references in this contact's currently shared projects. Does not read the prompt, chat or attachment contents.",
            "inputSchema": {
                "type": "object",
                "properties": { "taskId": { "type": "string" } },
                "required": ["taskId"],
                "additionalProperties": false
            },
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
        },
    ])
}

// ---------------------------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------------------------

// Match routing.ts privateProject on every read, including after a grant was made.
fn normalized(value: &str) -> String {
    value.replace('\\', "/").to_lowercase()
}

fn exclusions(ctx: &BridgeCtx) -> Option<Vec<String>> {
    let path = ctx.session_dir.join("routing-config.json");
    let raw = fs::read(path).ok()?;
    let config: Value = serde_json::from_slice(&raw).ok()?;
    config
        .get("never_send")?
        .as_array()?
        .iter()
        .map(|v| v.as_str().map(normalized))
        .collect()
}

fn private(record: &Value) -> bool {
    record["private"] == true || record["isPrivate"] == true
}

/// Opted-in, non-private projects as `(id, name)`, in `projects.json` order.
fn visible_projects(ctx: &BridgeCtx, agent: &AgentEntry) -> Vec<(String, String)> {
    let Ok(list) = load_projects(&ctx.session_dir.join("projects.json")) else {
        return Vec::new();
    };
    let Some(blocked) = exclusions(ctx) else {
        return Vec::new();
    };
    list.projects
        .iter()
        .filter_map(|p| {
            let id = p.get("id")?.as_str()?;
            if private(p)
                || ["id", "name", "root"]
                    .iter()
                    .filter_map(|key| p.get(key)?.as_str())
                    .any(|v| blocked.contains(&normalized(v)))
                || !agent.projects.iter().any(|allowed| allowed == id)
            {
                return None;
            }
            let name = p.get("name").and_then(Value::as_str).unwrap_or(id);
            Some((id.to_owned(), name.to_owned()))
        })
        .collect()
}

/// The root of a project this agent may see.
fn project_root(ctx: &BridgeCtx, agent: &AgentEntry, project_id: &str) -> Result<PathBuf, String> {
    if !visible_projects(ctx, agent)
        .iter()
        .any(|(id, _)| id == project_id)
    {
        return Err("Unknown project, or not shared with you.".into());
    }
    let list = load_projects(&ctx.session_dir.join("projects.json"))
        .map_err(|_| "Projects unavailable.".to_owned())?;
    list.projects
        .iter()
        .find(|p| p.get("id").and_then(Value::as_str) == Some(project_id))
        .and_then(|p| p.get("root").and_then(Value::as_str))
        .map(PathBuf::from)
        .filter(|r| r.is_dir())
        .ok_or_else(|| "The project's folder is not available on this machine right now.".into())
}

fn tool_project_files(
    ctx: &BridgeCtx,
    agent: &AgentEntry,
    tool: &str,
    args: &Value,
) -> Result<Value, String> {
    use crate::agent_bridge_files as files;
    let root = project_root(
        ctx,
        agent,
        args.get("projectId").and_then(Value::as_str).unwrap_or(""),
    )?;
    let text = |k: &str| {
        args.get(k)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
    };
    let num = |k: &str, d: usize| {
        args.get(k)
            .and_then(Value::as_u64)
            .map_or(d, |v| v as usize)
    };
    match tool {
        "clanker_list_files" => files::list_files(
            &root,
            text("path"),
            text("glob"),
            num("cursor", 0),
            num("limit", 200),
        ),
        "clanker_read_file" => files::read_file(
            &root,
            text("path").unwrap_or(""),
            num("startLine", 1),
            num("maxLines", 0),
        ),
        "clanker_search" => files::search_page(
            &root,
            text("query").unwrap_or(""),
            args.get("regex").and_then(Value::as_bool).unwrap_or(false),
            text("glob"),
            num("maxMatches", 0),
            num("cursor", 0),
        ),
        _ => files::git_info(
            &root,
            text("mode").unwrap_or("status"),
            text("rev"),
            text("path"),
            num("limit", 30),
            num("cursor", 0),
        ),
    }
}

/// Agents that may be told about waiting items, with the projects they may see.
fn delivery_targets(ctx: &BridgeCtx) -> Vec<(String, Vec<String>)> {
    let agents = ctx.agents(); // also notices a disconnect within one tick
    let dir = ctx.people_dir().join("events");
    if !dir.is_dir() {
        return Vec::new();
    }
    agents
        .into_iter()
        .filter(|a| dir.join(format!("{}.json", a.contact_id)).is_file())
        .map(|a| {
            let visible = visible_ids(ctx, &a);
            (a.contact_id, visible)
        })
        .collect()
}

fn visible_ids(ctx: &BridgeCtx, agent: &AgentEntry) -> Vec<String> {
    visible_projects(ctx, agent)
        .into_iter()
        .map(|(id, _)| id)
        .collect()
}

fn chats_dir(ctx: &BridgeCtx) -> String {
    ctx.session_dir.join("chats").to_string_lossy().into_owned()
}

fn load_chat(ctx: &BridgeCtx, chat_id: &str) -> Option<Value> {
    let store = ctx
        .shared
        .chats
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let chat = store.load(&chats_dir(ctx), chat_id).ok().flatten()?;
    drop(store);
    if private(&chat) {
        return None;
    }
    if let Some(root) = chat["projectRoot"].as_str() {
        if exclusions(ctx)?.contains(&normalized(root)) {
            return None;
        }
    }
    Some(chat)
}

/// `(role, text)` of user/assistant messages with text: never tool output, thoughts or attachments.
fn conversation(chat: &Value) -> Vec<(&str, &str)> {
    chat.get("messages")
        .and_then(Value::as_array)
        .map(|messages| {
            messages
                .iter()
                .filter_map(|m| {
                    let role = m.get("role")?.as_str()?;
                    let text = m.get("text")?.as_str()?;
                    ((role == "user" || role == "assistant") && !text.trim().is_empty())
                        .then_some((role, text))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn is_running(chat: &Value) -> bool {
    chat.get("messages")
        .and_then(Value::as_array)
        .and_then(|m| {
            m.iter()
                .rev()
                .find(|m| m.get("role").and_then(Value::as_str) == Some("assistant"))
        })
        .and_then(|m| m.get("inProgress"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn tool_overview(ctx: &BridgeCtx, agent: &AgentEntry) -> Value {
    let mut budget = OVERVIEW_MAX_CHATS;
    let projects: Vec<Value> = visible_projects(ctx, agent)
        .into_iter()
        .map(|(id, name)| {
            let summaries = {
                let mut store = ctx
                    .shared
                    .chats
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                store.list(&ChatsListParams {
                    session_dir: chats_dir(ctx),
                    project_id: Some(id.clone()),
                    exclude_project_ids: Vec::new(),
                    limit: None,
                })
            };
            let mut chats = Vec::new();
            for summary in summaries.chats.into_iter().filter(|c| !c.archived) {
                if chats.len() >= OVERVIEW_CHATS_PER_PROJECT || budget == 0 {
                    break;
                }
                let Some(chat) = load_chat(ctx, &summary.id) else {
                    continue;
                };
                if chat["projectId"].as_str() != Some(id.as_str()) {
                    continue;
                }
                budget -= 1;
                let convo = conversation(&chat);
                let last = |role: &str| {
                    convo
                        .iter()
                        .rev()
                        .find(|(r, _)| *r == role)
                        .map(|(_, t)| redacted_excerpt(t, OVERVIEW_EXCERPT))
                        .unwrap_or_default()
                };
                chats.push(json!({
                    "chatId": summary.id,
                    "title": redacted_excerpt(&summary.title, 120),
                    "agent": summary.agent,
                    "running": is_running(&chat),
                    "lastActivityMs": summary.updated_ms,
                    "lastPrompt": last("user"),
                    "lastReply": last("assistant"),
                }));
            }
            json!({ "projectId": id, "name": name, "chats": chats })
        })
        .collect();
    let note = if projects.is_empty() {
        "No projects are shared with you yet. The developer chooses them in Clanker → People."
    } else {
        "Excerpts are redacted. Use clanker_read_chat for more of one chat."
    };
    json!({ "projects": projects, "note": note })
}

fn tool_read_chat(ctx: &BridgeCtx, agent: &AgentEntry, args: &Value) -> Result<Value, String> {
    const NOT_FOUND: &str = "Chat not found, or not shared with you.";
    let chat_id = args.get("chatId").and_then(Value::as_str).unwrap_or("");
    if !is_valid_chat_id(chat_id) {
        return Err(NOT_FOUND.into());
    }
    let turns = args
        .get("turns")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_TURNS)
        .clamp(1, MAX_TURNS) as usize;
    let chat = load_chat(ctx, chat_id).ok_or(NOT_FOUND)?;
    let project_id = chat.get("projectId").and_then(Value::as_str).unwrap_or("");
    let visible = visible_projects(ctx, agent);
    if project_id.is_empty() || !visible.iter().any(|(id, _)| id == project_id) {
        return Err(NOT_FOUND.into());
    }
    // Group into turns: a user message and the assistant replies that follow it.
    let mut grouped: Vec<(Vec<&str>, Vec<&str>)> = Vec::new();
    for (role, text) in conversation(&chat) {
        match (role, grouped.last_mut()) {
            ("user", _) | (_, None) => {
                grouped.push(if role == "user" {
                    (vec![text], Vec::new())
                } else {
                    (Vec::new(), vec![text])
                });
            }
            (_, Some(last)) => last.1.push(text),
        }
    }
    // Page backwards from `beforeTurn` (exclusive, default: the end), within a size budget.
    let total = grouped.len();
    let end = args
        .get("beforeTurn")
        .and_then(Value::as_u64)
        .map_or(total, |b| (b as usize).min(total));
    let mut start = end;
    let mut budget = READ_BUDGET;
    let mut out: Vec<Value> = Vec::new();
    while start > 0 && end - start < turns {
        let (prompt, reply) = &grouped[start - 1];
        let prompt = redacted_excerpt(&prompt.join("\n\n"), READ_EXCERPT);
        let reply = redacted_excerpt(&reply.join("\n\n"), READ_EXCERPT);
        let size = prompt.len() + reply.len();
        if size > budget && !out.is_empty() {
            break;
        }
        budget = budget.saturating_sub(size);
        start -= 1;
        out.push(json!({ "turn": start, "prompt": prompt, "reply": reply }));
    }
    out.reverse();
    Ok(json!({
        "chatId": chat_id,
        "projectId": project_id,
        "title": redacted_excerpt(chat.get("title").and_then(Value::as_str).unwrap_or(""), 120),
        "agent": chat.get("agent").and_then(Value::as_str),
        "running": is_running(&chat),
        "totalTurns": total,
        "turns": out,
        "nextBeforeTurn": if start > 0 { json!(start) } else { Value::Null },
    }))
}

fn tool_send_message(ctx: &BridgeCtx, agent: &AgentEntry, args: &Value) -> Result<Value, String> {
    let text = args
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if text.is_empty() {
        return Err("text is required.".into());
    }
    if text.chars().count() > MAX_MESSAGE_CHARS {
        return Err(format!(
            "Message too long: at most {MAX_MESSAGE_CHARS} characters."
        ));
    }
    let mut event = json!({
        "id": new_id(),
        "ts": now_ms(),
        "type": "message",
        "from": "agent",
        "text": text,
        "via": "bridge",
    });
    if let Some(project_id) = args
        .get("projectId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        if !visible_projects(ctx, agent)
            .iter()
            .any(|(id, _)| id == project_id)
        {
            return Err("Unknown project.".into());
        }
        event["projectId"] = json!(project_id);
    }
    if let Some(chat_id) = args
        .get("chatId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        // A chat the agent may read, or one the user wrote to it from.
        let shared = is_valid_chat_id(chat_id)
            && (load_chat(ctx, chat_id).is_some_and(|chat| {
                let project = chat.get("projectId").and_then(Value::as_str).unwrap_or("");
                visible_projects(ctx, agent)
                    .iter()
                    .any(|(id, _)| id == project)
            }) || read_events(&ctx.people_dir(), &agent.contact_id)
                .iter()
                .any(|e| e["chatId"] == chat_id && e["from"] == "me"));
        if !shared {
            return Err("Unknown chat, or not shared with you. Omit chatId.".into());
        }
        event["chatId"] = json!(chat_id);
    }
    append_event(&ctx.people_dir(), &agent.contact_id, &event)?;
    Ok(json!({
        "ok": true,
        "id": event["id"],
        "note": "Delivered to the developer's Clanker inbox. Nothing runs until they act on it.",
    }))
}

// ---------------------------------------------------------------------------------------------
// Thread files (shared on-disk contract with extensions/chat/lib/people.ts)
// ---------------------------------------------------------------------------------------------

pub(crate) fn read_events(dir: &Path, contact_id: &str) -> Vec<Value> {
    let Ok(text) = fs::read_to_string(dir.join(format!("{contact_id}.jsonl"))) else {
        return Vec::new();
    };
    text.lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|v| v.get("type").is_some_and(Value::is_string))
        .collect()
}

fn ends_mid_line(file: &Path) -> bool {
    let Ok(mut f) = fs::File::open(file) else {
        return false;
    };
    let Ok(len) = f.seek(SeekFrom::End(0)) else {
        return false;
    };
    if len == 0 || f.seek(SeekFrom::End(-1)).is_err() {
        return false;
    }
    let mut last = [0u8; 1];
    f.read_exact(&mut last).is_ok() && last[0] != b'\n'
}

/// Appends one JSON line (`O_APPEND`, mode 0600), starting a fresh line after a torn one.
pub(crate) fn append_event(dir: &Path, contact_id: &str, event: &Value) -> Result<(), String> {
    append_event_sized(dir, contact_id, event, MAX_LINE_BYTES)
}

/// `append_event` with a caller-chosen line limit (task events carry whole prompts).
pub(crate) fn append_event_sized(
    dir: &Path,
    contact_id: &str,
    event: &Value,
    max_line: usize,
) -> Result<(), String> {
    if !is_valid_contact_id(contact_id) {
        return Err("Unknown contact.".into());
    }
    let mut line = serde_json::to_string(event).map_err(|e| e.to_string())?;
    line.push('\n');
    if line.len() > max_line {
        return Err("Message too long.".into());
    }
    fs::create_dir_all(dir).map_err(|_| "Could not write the message.".to_owned())?;
    let file = dir.join(format!("{contact_id}.jsonl"));
    if ends_mid_line(&file) {
        line.insert(0, '\n');
    }
    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts
        .open(&file)
        .map_err(|_| "Could not write the message.".to_owned())?;
    f.write_all(line.as_bytes())
        .map_err(|_| "Could not write the message.".to_owned())
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// A random UUID v4 string (the TypeScript side uses `crypto.randomUUID()`).
pub(crate) fn new_id() -> String {
    let raw = random_hex(16).unwrap_or_else(|_| format!("{:032x}", now_ms()));
    let mut b: Vec<char> = raw.chars().collect();
    b[12] = '4';
    b[16] = ['8', '9', 'a', 'b'][(b[16].to_digit(16).unwrap_or(0) & 3) as usize];
    let s: String = b.into_iter().collect();
    format!(
        "{}-{}-{}-{}-{}",
        &s[0..8],
        &s[8..12],
        &s[12..16],
        &s[16..20],
        &s[20..32]
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_token_parsing() {
        assert_eq!(mcp_path_token("/mcp"), Some(None));
        assert_eq!(
            mcp_path_token("/mcp/clk_abc%2D"),
            Some(Some("clk_abc-".into()))
        );
        assert_eq!(mcp_path_token("/mcp/a/b"), None);
        assert_eq!(mcp_path_token("/mcpx"), None);
    }

    #[test]
    fn ids_look_like_uuid_v4() {
        let id = new_id();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!("89ab".contains(&id[19..20]));
    }

    #[test]
    fn append_repairs_torn_line() {
        let dir = std::env::temp_dir().join(format!("clanker-bridge-unit-{}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        let id = "contact-0001";
        fs::write(dir.join(format!("{id}.jsonl")), b"{\"torn\":").unwrap();
        append_event(
            &dir,
            id,
            &json!({ "id": "x", "type": "message", "from": "me" }),
        )
        .unwrap();
        let events = read_events(&dir, id);
        assert_eq!(events.len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }
}
