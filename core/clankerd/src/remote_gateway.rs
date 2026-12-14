//! Authenticated Tokio HTTP/1.1 Remote Gateway embedded in `clankerd` (CORE-01 Tier 2 / SERVER-01).
//!
//! Security defaults match `extensions/chat/lib/remote-gateway.js`:
//! - Loopback-only (`127.0.0.1`) unless explicitly opted in with `allow_lan = true`.
//! - Constant-time bearer token authentication (`subtle::ConstantTimeEq`) on all private routes.
//! - Private-project isolation (`private_project_ids` are excluded from `/api/chats` and `/api/chats/:id`).
//! - Strict security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
//!   `Cache-Control: no-store`, `Referrer-Policy: no-referrer`).
//! - Zero heavy web framework dependencies: runs directly on `tokio::net::TcpListener`.

use std::collections::{BTreeMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use clanker_core::chat_store::{is_valid_chat_id, DaemonChatStore};
use clanker_core::scheduler::queue_snapshot_filtered_json;
use clanker_core::search::DaemonSearchIndex;
use clanker_core::usage_history::DaemonUsageCache;
use clanker_protocol::{
    ChatsListParams, GatewayStartParams, GatewayStatusResult, SearchMessagesParams,
    UsageSummarizeParams,
};
use serde_json::json;
use subtle::ConstantTimeEq;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{broadcast, oneshot};

use crate::auth::Token;

const MAX_REQUEST_LINE: usize = 8192;
const MAX_HEADERS: usize = 64;
const READ_TIMEOUT: Duration = Duration::from_secs(10);

pub struct GatewayShared {
    pub search: Mutex<DaemonSearchIndex>,
    pub usage: Mutex<DaemonUsageCache>,
    pub chats: Mutex<DaemonChatStore>,
}

struct GatewayConfig {
    token: String,
    session_dir: String,
    scheduler_file: Option<String>,
    private_project_ids: HashSet<String>,
}

struct RunningGateway {
    addr: SocketAddr,
    token: String,
    shutdown: Option<oneshot::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl RunningGateway {
    fn status(&self) -> GatewayStatusResult {
        GatewayStatusResult {
            running: true,
            url: Some(format!("http://{}", self.addr)),
            bind: Some(self.addr.ip().to_string()),
            port: Some(self.addr.port()),
            token: Some(self.token.clone()),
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

impl Drop for RunningGateway {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Manages a single optional Tokio HTTP Remote Gateway instance inside `clankerd`.
#[derive(Default)]
pub struct GatewayManager {
    active: Option<RunningGateway>,
}

impl GatewayManager {
    pub fn start(
        &mut self,
        params: &GatewayStartParams,
        shared: Arc<GatewayShared>,
    ) -> Result<GatewayStatusResult, String> {
        let session = Path::new(&params.session_dir);
        if !session.is_absolute() {
            return Err("sessionDir must be an absolute path".into());
        }
        let bind_str = params.bind.as_deref().unwrap_or("127.0.0.1").trim();
        let ip: IpAddr = bind_str
            .parse()
            .map_err(|_| format!("invalid bind IP address: {bind_str}"))?;
        if !ip.is_loopback() && !params.allow_lan {
            return Err("non-loopback bind refused unless allowLan is explicitly true".into());
        }
        let port = params.port.unwrap_or(0);
        let token = match params
            .token
            .as_deref()
            .map(str::trim)
            .filter(|s| s.len() >= 16)
        {
            Some(t) => t.to_owned(),
            None => Token::generate()
                .map_err(|e| format!("failed to generate gateway token: {e}"))?
                .expose()
                .to_owned(),
        };

        // Stop any existing gateway cleanly before starting the replacement.
        self.stop();

        let cfg = Arc::new(GatewayConfig {
            token: token.clone(),
            session_dir: params.session_dir.clone(),
            scheduler_file: params.scheduler_file.clone(),
            private_project_ids: params.private_project_ids.iter().cloned().collect(),
        });

        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
        let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<Result<SocketAddr, String>>(1);

        let thread = std::thread::Builder::new()
            .name("clankerd-http".into())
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

                let (events_tx, _) = broadcast::channel::<String>(64);

                let bound = runtime.block_on(async move {
                    let listener = match TcpListener::bind(SocketAddr::new(ip, port)).await {
                        Ok(listener) => listener,
                        Err(e) => {
                            let _ = ready_tx.send(Err(format!("failed to bind {ip}:{port}: {e}")));
                            return false;
                        }
                    };
                    let local_addr = match listener.local_addr() {
                        Ok(addr) => addr,
                        Err(e) => {
                            let _ = ready_tx.send(Err(format!("failed to read local_addr: {e}")));
                            return false;
                        }
                    };
                    let _ = ready_tx.send(Ok(local_addr));

                    loop {
                        tokio::select! {
                            _ = &mut shutdown_rx => break,
                            accepted = listener.accept() => {
                                match accepted {
                                    Ok((stream, _peer)) => {
                                        let s = Arc::clone(&shared);
                                        let c = Arc::clone(&cfg);
                                        let ev = events_tx.clone();
                                        tokio::spawn(async move {
                                            let _ = handle_connection(stream, s, c, ev).await;
                                        });
                                    }
                                    Err(_) => tokio::time::sleep(Duration::from_millis(25)).await,
                                }
                            }
                        }
                    }
                    true
                });

                if bound {
                    runtime.shutdown_timeout(Duration::from_millis(400));
                }
            })
            .map_err(|e| format!("failed to spawn gateway thread: {e}"))?;

        let bound_addr = match ready_rx.recv() {
            Ok(Ok(addr)) => addr,
            Ok(Err(err)) => {
                let _ = thread.join();
                return Err(err);
            }
            Err(_) => {
                let _ = thread.join();
                return Err("gateway thread exited before binding".into());
            }
        };

        let running = RunningGateway {
            addr: bound_addr,
            token,
            shutdown: Some(shutdown_tx),
            thread: Some(thread),
        };
        let status = running.status();
        self.active = Some(running);
        Ok(status)
    }

    pub fn status(&self) -> GatewayStatusResult {
        match &self.active {
            Some(r) => r.status(),
            None => GatewayStatusResult {
                running: false,
                ..Default::default()
            },
        }
    }

    pub fn stop(&mut self) -> GatewayStatusResult {
        if let Some(mut running) = self.active.take() {
            running.stop();
        }
        GatewayStatusResult {
            running: false,
            ..Default::default()
        }
    }
}

fn token_matches(expected: &str, supplied: &str) -> bool {
    let a = expected.as_bytes();
    let b = supplied.as_bytes();
    a.len() == b.len() && bool::from(a.ct_eq(b))
}

fn percent_decode(input: &str, plus_as_space: bool) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if plus_as_space && bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(val) = u8::from_str_radix(hex, 16) {
                out.push(val);
                i += 3;
                continue;
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_query(query: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        map.insert(percent_decode(k, true), percent_decode(v, true));
    }
    map
}

/// Reads at most `max_bytes` into `out` (returning `InvalidData` if the line exceeds the cap),
/// preventing unbounded heap allocation from hostile HTTP peers sending lines without `\n`.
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

async fn write_json(
    stream: &mut TcpStream,
    status_code: u16,
    reason: &str,
    body: &serde_json::Value,
) -> std::io::Result<()> {
    let payload = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let headers = format!(
        "HTTP/1.1 {status_code} {reason}\r\n\
         Content-Type: application/json; charset=utf-8\r\n\
         Content-Length: {}\r\n\
         X-Content-Type-Options: nosniff\r\n\
         X-Frame-Options: DENY\r\n\
         Referrer-Policy: no-referrer\r\n\
         Cache-Control: no-store\r\n\
         Connection: close\r\n\r\n",
        payload.len()
    );
    stream.write_all(headers.as_bytes()).await?;
    stream.write_all(&payload).await?;
    stream.flush().await
}

async fn handle_connection(
    stream: TcpStream,
    shared: Arc<GatewayShared>,
    cfg: Arc<GatewayConfig>,
    events_tx: broadcast::Sender<String>,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream);
    let req_line = match read_line_capped(&mut reader, MAX_REQUEST_LINE).await {
        Ok(Some(line)) => line,
        Ok(None) => return Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => {
            let mut stream = reader.into_inner();
            return write_json(
                &mut stream,
                431,
                "Request Header Fields Too Large",
                &json!({ "error": "request line too large" }),
            )
            .await;
        }
        Err(e) => return Err(e),
    };
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");

    let mut auth_header: Option<String> = None;
    for _ in 0..MAX_HEADERS {
        let line = match read_line_capped(&mut reader, MAX_REQUEST_LINE).await {
            Ok(Some(line)) => line,
            Ok(None) => break,
            Err(e) if e.kind() == std::io::ErrorKind::InvalidData => {
                let mut stream = reader.into_inner();
                return write_json(
                    &mut stream,
                    431,
                    "Request Header Fields Too Large",
                    &json!({ "error": "header line too large" }),
                )
                .await;
            }
            Err(e) => return Err(e),
        };
        if line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("authorization") {
                auth_header = Some(value.trim().to_owned());
            }
        }
    }

    let mut stream = reader.into_inner();
    if method != "GET" {
        return write_json(
            &mut stream,
            405,
            "Method Not Allowed",
            &json!({ "error": "method not allowed" }),
        )
        .await;
    }

    let (path, query_str) = target.split_once('?').unwrap_or((target, ""));
    let query = parse_query(query_str);

    if path == "/api/health" {
        return write_json(
            &mut stream,
            200,
            "OK",
            &json!({ "ok": true, "engine": "clankerd-tokio" }),
        )
        .await;
    }

    // Constant-time bearer check (`Authorization: Bearer ...` on all routes; `?token=` allowed
    // only on `/api/events` because browser `EventSource` cannot set custom Authorization headers).
    let supplied_token = auth_header
        .as_deref()
        .and_then(|h| {
            h.strip_prefix("Bearer ")
                .or_else(|| h.strip_prefix("bearer "))
        })
        .map(str::trim)
        .or_else(|| {
            if path == "/api/events" {
                query.get("token").map(String::as_str)
            } else {
                None
            }
        })
        .unwrap_or("");

    if !token_matches(&cfg.token, supplied_token) {
        return write_json(
            &mut stream,
            401,
            "Unauthorized",
            &json!({ "error": "unauthorized" }),
        )
        .await;
    }

    if path == "/api/events" {
        let headers = "HTTP/1.1 200 OK\r\n\
             Content-Type: text/event-stream\r\n\
             Cache-Control: no-store\r\n\
             X-Content-Type-Options: nosniff\r\n\
             Connection: keep-alive\r\n\r\n\
             event: ready\ndata: {\"engine\":\"clankerd-tokio\"}\n\n";
        stream.write_all(headers.as_bytes()).await?;
        stream.flush().await?;
        let mut rx = events_tx.subscribe();
        let mut tick = tokio::time::interval(Duration::from_secs(15));
        loop {
            tokio::select! {
                _ = tick.tick() => {
                    if stream.write_all(b": keepalive\n\n").await.is_err() { break; }
                    let _ = stream.flush().await;
                }
                msg = rx.recv() => match msg {
                    Ok(ev) => {
                        if stream.write_all(format!("data: {ev}\n\n").as_bytes()).await.is_err() { break; }
                        let _ = stream.flush().await;
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                }
            }
        }
        return Ok(());
    }

    if path == "/api/chats" {
        let project_id = query.get("projectId").cloned();
        let limit = query.get("limit").and_then(|s| s.parse::<usize>().ok());
        let params = ChatsListParams {
            session_dir: cfg.session_dir.clone(),
            project_id,
            exclude_project_ids: cfg.private_project_ids.iter().cloned().collect(),
            limit,
        };
        let res = {
            let mut store = shared
                .chats
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            store.list(&params)
        };
        return write_json(
            &mut stream,
            200,
            "OK",
            &serde_json::to_value(res).unwrap_or_else(|_| json!({})),
        )
        .await;
    }

    if let Some(raw_id) = path.strip_prefix("/api/chats/") {
        let chat_id = percent_decode(raw_id, false);
        if !is_valid_chat_id(&chat_id) {
            return write_json(
                &mut stream,
                400,
                "Bad Request",
                &json!({ "error": "invalid chat id" }),
            )
            .await;
        }
        let loaded = {
            let store = shared
                .chats
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            store.load(&cfg.session_dir, &chat_id)
        };
        return match loaded {
            Ok(Some(chat)) => {
                let is_private = chat
                    .get("projectId")
                    .and_then(serde_json::Value::as_str)
                    .is_some_and(|pid| cfg.private_project_ids.contains(pid));
                if is_private {
                    write_json(
                        &mut stream,
                        404,
                        "Not Found",
                        &json!({ "error": "not found" }),
                    )
                    .await
                } else {
                    write_json(&mut stream, 200, "OK", &chat).await
                }
            }
            Ok(None) => {
                write_json(
                    &mut stream,
                    404,
                    "Not Found",
                    &json!({ "error": "not found" }),
                )
                .await
            }
            Err(_) => {
                write_json(
                    &mut stream,
                    500,
                    "Internal Server Error",
                    &json!({ "error": "load failed" }),
                )
                .await
            }
        };
    }

    if path == "/api/search" {
        let q = query.get("q").cloned().unwrap_or_default();
        let excluded_chat_ids: Vec<String> = if cfg.private_project_ids.is_empty() {
            Vec::new()
        } else {
            let mut store = shared
                .chats
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            store
                .list(&ChatsListParams {
                    session_dir: cfg.session_dir.clone(),
                    project_id: None,
                    exclude_project_ids: Vec::new(),
                    limit: None,
                })
                .chats
                .into_iter()
                .filter(|c| {
                    c.project_id
                        .as_deref()
                        .is_some_and(|pid| cfg.private_project_ids.contains(pid))
                })
                .map(|c| c.id)
                .collect()
        };
        let params = SearchMessagesParams {
            query: q,
            session_dir: Some(cfg.session_dir.clone()),
            live_chats: Vec::new(),
            exclude_ids: excluded_chat_ids,
        };
        let res = {
            let mut idx = shared
                .search
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            idx.search(&params)
        };
        return write_json(
            &mut stream,
            200,
            "OK",
            &serde_json::to_value(res).unwrap_or_else(|_| json!({})),
        )
        .await;
    }

    if path == "/api/usage" {
        let range = query.get("range").cloned().unwrap_or_else(|| "30d".into());
        let params = UsageSummarizeParams {
            session_dir: Some(cfg.session_dir.clone()),
            range,
            ..Default::default()
        };
        let summary = {
            let mut cache = shared
                .usage
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            cache.summarize(&params)
        };
        return write_json(&mut stream, 200, "OK", &summary).await;
    }

    if path == "/api/scheduler" {
        let body = match &cfg.scheduler_file {
            Some(f) => queue_snapshot_filtered_json(Path::new(f), &cfg.private_project_ids),
            None => json!({ "total": 0, "active": 0, "interrupted": 0, "due": 0, "tasks": [] }),
        };
        return write_json(&mut stream, 200, "OK", &body).await;
    }

    write_json(
        &mut stream,
        404,
        "Not Found",
        &json!({ "error": "not found" }),
    )
    .await
}
