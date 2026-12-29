//! Serves the hub's web page and its small API.
//!
//! Plain HTTP/1.1, one request per connection. Rules for every request that changes something: a paired
//! device, a header a foreign web page cannot send without being asked first, and the same origin.
//! A page follows a chat over one event stream. The hub sends what changed since the last message, so a
//! phone that was asleep reconnects and is right again without replaying anything.

use std::collections::{BTreeMap, HashMap};
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use clanker_protocol::{AnswerValue, PermissionMode, RespondApprovalCommand, RpcError};
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::io::Write as _;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{broadcast, oneshot};
use tokio::time::timeout;

use crate::hub::lock;
use crate::hub_care::{health, memory_mb};
use crate::hub_chats::{
    AnswerParams, ApproveParams, DecideParams, GetParams, Live, OpenParams, SendParams,
    SuggestParams, UpdateParams, Watched,
};
use crate::hub_code::{AttachParams, ChatParams};
use crate::hub_web::{Device, HubWeb, Role};
use crate::remote_gateway::{parse_query, percent_decode, read_line_capped};
use crate::state::now_unix_ms;
use crate::workspace_sync::{DraftPatch, PresencePatch, QueuePatch, SchedulerPatch, WorkspacePut};

include!(concat!(env!("OUT_DIR"), "/web_assets.rs"));

const MAX_LINE: usize = 8192;
const MAX_HEADERS: usize = 64;
const MAX_BODY: usize = 512 * 1024;
const MAX_CALL: usize = 256 * 1024;
const MAX_FILE: usize = 25 * 1024 * 1024;
/// Connections that have not said yet who they are: together, and from one address of the network.
const MAX_NEW: usize = 512;
const MAX_NEW_FROM_ONE: usize = 32;
/// Requests of one paired device, of everybody else together, and from Teams. Each has its own places, so
/// none can take those of another.
const MAX_CALLS: usize = 48;
const MAX_STRANGERS: usize = 48;
const MAX_TEAMS: usize = 32;
/// Open pages of one device.
const MAX_PAGES: usize = 12;
const HEAD_TIME: Duration = Duration::from_secs(15);
const BODY_TIME: Duration = Duration::from_secs(120);
/// An answer up to this size is sent within `HEAD_TIME`, whoever asked.
const SMALL: usize = 256 * 1024;
const FLUSH: Duration = Duration::from_millis(150);
const LIST_FLUSH: Duration = Duration::from_millis(900);
const KEEPALIVE: Duration = Duration::from_secs(20);
const RECHECK: Duration = Duration::from_secs(10);
const LAST_MESSAGES: usize = 60;
const COOKIE_AGE: u64 = 400 * 24 * 3600;
const OUTPUT_CHARS: usize = 6_000;
const DIFF_CHARS: usize = 24_000;
const STEP_CHARS: usize = 300;
const SECURITY_HEADERS: &str = "X-Content-Type-Options: nosniff\r\n\
    X-Frame-Options: DENY\r\n\
    Referrer-Policy: no-referrer\r\n\
    Cross-Origin-Resource-Policy: same-origin\r\n\
    Cross-Origin-Opener-Policy: same-origin\r\n\
    Permissions-Policy: camera=(), microphone=(), geolocation=()\r\n\
    Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; \
img-src 'self' blob:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; \
form-action 'none'; frame-ancestors 'none'\r\n";
const MAX_KEEPALIVE_REQS: usize = 64;
const KEEPALIVE_IDLE: Duration = Duration::from_secs(15);

#[derive(Clone)]
enum Note {
    /// Saved in a new form.
    Chat(String),
    /// The running reply grew; `true` when it now waits for an answer, or no longer does.
    Live(String, bool),
    /// Prompt queue, draft, scheduled prompt, or live presence changed on the hub shelf.
    Workspace,
    /// Anything may have changed.
    All,
}

#[derive(Default)]
struct Status {
    port: Option<u16>,
    problem: Option<String>,
}

pub struct WebServer {
    status: Arc<Mutex<Status>>,
    notes: broadcast::Sender<Note>,
    stopping: Arc<AtomicBool>,
    stop: Option<oneshot::Sender<()>>,
    threads: Vec<JoinHandle<()>>,
}

impl WebServer {
    pub fn start(web: Arc<HubWeb>) -> std::io::Result<Self> {
        let (notes, _) = broadcast::channel(512);
        let status = Arc::new(Mutex::new(Status::default()));
        let stopping = Arc::new(AtomicBool::new(false));
        let (stop, stopped) = oneshot::channel();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .max_blocking_threads(16)
            .build()?;
        let feed = {
            let (web, notes, stopping) = (Arc::clone(&web), notes.clone(), Arc::clone(&stopping));
            thread::Builder::new()
                .name("clankerd-web-feed".into())
                .spawn(move || feed(&web, &notes, &stopping))?
        };
        let workspace_feed = {
            let (web, notes, stopping) = (Arc::clone(&web), notes.clone(), Arc::clone(&stopping));
            thread::Builder::new()
                .name("clankerd-web-workspace".into())
                .spawn(move || workspace_feed(&web, &notes, &stopping))?
        };
        let server = {
            let (status, notes) = (Arc::clone(&status), notes.clone());
            thread::Builder::new()
                .name("clankerd-web".into())
                .spawn(move || {
                    runtime.block_on(async {
                        tokio::select! {
                            () = listen(web, status, notes) => {}
                            _ = stopped => {}
                        }
                    });
                    runtime.shutdown_timeout(Duration::from_millis(400));
                })?
        };
        Ok(Self {
            status,
            notes,
            stopping,
            stop: Some(stop),
            threads: vec![server, feed, workspace_feed],
        })
    }

    pub fn port(&self) -> Option<u16> {
        lock(&self.status).port
    }
    pub fn problem(&self) -> Option<String> {
        lock(&self.status).problem.clone()
    }
    pub fn poke(&self) {
        let _ = self.notes.send(Note::All);
    }

    /// Waits until it listens or says why it cannot.
    pub fn wait_settled(&self, limit: Duration) {
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            let status = lock(&self.status);
            if status.port.is_some() || status.problem.is_some() {
                return;
            }
            drop(status);
            thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for WebServer {
    fn drop(&mut self) {
        self.stopping.store(true, Ordering::SeqCst);
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        for thread in self.threads.drain(..) {
            let _ = thread.join();
        }
    }
}

/// Wakes open `hub-web` SSE pages in <5ms whenever synced queues, drafts, scheduler, or presence change.
fn workspace_feed(web: &HubWeb, notes: &broadcast::Sender<Note>, stopping: &AtomicBool) {
    let (mut rev, mut prev) = web.code.shelf.workspace_revs();
    while !stopping.load(Ordering::SeqCst) {
        let (next_rev, next_prev) =
            web.code
                .shelf
                .wait_workspace_change(rev, prev, Duration::from_millis(500));
        if next_rev != rev || next_prev != prev {
            rev = next_rev;
            prev = next_prev;
            let _ = notes.send(Note::Workspace);
        }
    }
}

/// Turns what happens in the chats into short notes for the open pages.
fn feed(web: &HubWeb, notes: &broadcast::Sender<Note>, stopping: &AtomicBool) {
    while !stopping.load(Ordering::SeqCst) {
        let watching = web.chats.watch();
        let _ = notes.send(Note::All);
        loop {
            match watching.recv_timeout(Duration::from_millis(500)) {
                Ok(Watched::Changed { chat_id, .. }) => {
                    let _ = notes.send(Note::Chat(chat_id));
                }
                Ok(Watched::Event { chat_id, event, .. }) => {
                    let asks = event
                        .get("type")
                        .and_then(Value::as_str)
                        .is_some_and(|t| t.starts_with("approval_") || t.starts_with("question_"));
                    let _ = notes.send(Note::Live(chat_id, asks));
                }
                Err(RecvTimeoutError::Timeout) if stopping.load(Ordering::SeqCst) => return,
                Err(RecvTimeoutError::Timeout) => {}
                // Too slow for a moment: start over, everybody looks again.
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
    }
}

/// How many connections each kind of caller has open.
#[derive(Default)]
struct Places(Mutex<HashMap<String, usize>>);

impl Places {
    fn take(self: &Arc<Self>, kind: String, limit: usize) -> Option<Seat> {
        let mut all = lock(&self.0);
        let count = all.entry(kind.clone()).or_default();
        if *count >= limit {
            return None;
        }
        *count += 1;
        Some(Seat(Arc::clone(self), kind))
    }
}

struct Seat(Arc<Places>, String);

impl Drop for Seat {
    fn drop(&mut self) {
        let mut all = lock(&self.0 .0);
        if let Some(count) = all.get_mut(&self.1) {
            *count -= 1;
            if *count == 0 {
                all.remove(&self.1);
            }
        }
    }
}

async fn listen(web: Arc<HubWeb>, status: Arc<Mutex<Status>>, notes: broadcast::Sender<Note>) {
    let places = Arc::new(Places::default());
    loop {
        let problem = match address(&web).await {
            Ok(wanted) => match TcpListener::bind(wanted).await {
                Ok(listener) => {
                    let port = listener.local_addr().ok().map(|a| a.port());
                    *lock(&status) = Status {
                        port,
                        problem: None,
                    };
                    accept(&web, &listener, wanted, &places, &notes).await;
                    "The network address of this computer changed.".to_owned()
                }
                Err(e) => format!("Port {} cannot be used: {e}", wanted.port()),
            },
            Err(problem) => problem,
        };
        *lock(&status) = Status {
            port: None,
            problem: Some(problem),
        };
        tokio::time::sleep(RECHECK).await;
    }
}

/// Finding out may take seconds, and this thread serves every phone.
async fn address(web: &Arc<HubWeb>) -> Result<SocketAddr, String> {
    let web = Arc::clone(web);
    tokio::task::spawn_blocking(move || web.listen_address())
        .await
        .unwrap_or_else(|e| Err(e.to_string()))
}

/// Runs until the computer has another address than the one it listens on.
async fn accept(
    web: &Arc<HubWeb>,
    listener: &TcpListener,
    bound: SocketAddr,
    places: &Arc<Places>,
    notes: &broadcast::Sender<Note>,
) {
    let moved = async {
        loop {
            tokio::time::sleep(RECHECK).await;
            if address(web).await.is_ok_and(|now| now != bound) {
                return;
            }
        }
    };
    tokio::pin!(moved);
    loop {
        tokio::select! {
            () = &mut moved => return,
            accepted = listener.accept() => match accepted {
                Ok((stream, from)) => {
                    let from = from.ip();
                    // A proxy on this computer brings everybody from the same address.
                    let one = if from.is_loopback() {
                        MAX_NEW
                    } else {
                        MAX_NEW_FROM_ONE
                    };
                    let seats = places
                        .take("new".into(), MAX_NEW)
                        .zip(places.take(format!("new {from}"), one));
                    let Some(seat) = seats else {
                        continue;
                    };
                    let (web, notes, places) = (Arc::clone(web), notes.clone(), Arc::clone(places));
                    tokio::spawn(async move {
                        let _ = stream.set_nodelay(true);
                        let _ = handle(stream, from, web, notes, places, seat).await;
                    });
                }
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        }
    }
}

// --- One request -------------------------------------------------------------------------------

struct Request {
    method: String,
    path: String,
    query: BTreeMap<String, String>,
    headers: BTreeMap<String, String>,
}

impl Request {
    fn header(&self, name: &str) -> &str {
        self.headers.get(name).map_or("", String::as_str)
    }

    fn cookie(&self, name: &str) -> Option<&str> {
        self.header("cookie").split(';').find_map(|pair| {
            let (key, value) = pair.trim().split_once('=')?;
            (key == name).then_some(value)
        })
    }

    /// Whether the page that asks is ours. Browsers add `Origin` to every POST.
    fn is_from_our_page(&self) -> bool {
        if self.header("x-clanker") != "1" {
            return false;
        }
        let origin = self.header("origin");
        origin.is_empty()
            || origin
                .split_once("://")
                .is_some_and(|(_, host)| host.eq_ignore_ascii_case(self.header("host")))
    }
}

struct Reply {
    status: u16,
    mime: &'static str,
    body: Vec<u8>,
    pre_gzip: Option<&'static [u8]>,
    cookie: Option<String>,
    etag: Option<&'static str>,
    immutable: bool,
}

impl Reply {
    fn json(status: u16, value: &Value) -> Self {
        Self {
            status,
            mime: "application/json; charset=utf-8",
            body: serde_json::to_vec(value).unwrap_or_default(),
            pre_gzip: None,
            cookie: None,
            etag: None,
            immutable: false,
        }
    }

    fn error(status: u16, code: &str, text: &str) -> Self {
        Self::json(status, &json!({ "error": { "code": code, "text": text } }))
    }

    fn accepts_gzip(accept_encoding: &str) -> bool {
        accept_encoding.split(',').any(|part| {
            part.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("gzip")
        })
    }

    fn is_compressible(&self) -> bool {
        self.status == 200
            && self.body.len() >= 512
            && (self.mime.starts_with("application/json")
                || self.mime.starts_with("text/")
                || self.mime.starts_with("application/javascript")
                || self.mime.starts_with("image/svg+xml")
                || self.mime.starts_with("application/manifest+json"))
    }

    fn maybe_gzip(mut self, accept_encoding: &str) -> (Self, bool) {
        if self.status == 200 && Self::accepts_gzip(accept_encoding) {
            if let Some(gz) = self.pre_gzip.take() {
                self.body = gz.to_vec();
                return (self, true);
            }
        }
        if !self.is_compressible() || !Self::accepts_gzip(accept_encoding) {
            return (self, false);
        }
        let mut enc = GzEncoder::new(Vec::with_capacity(self.body.len() / 3), Compression::fast());
        if enc.write_all(&self.body).is_ok() {
            if let Ok(compressed) = enc.finish() {
                if compressed.len() + 32 < self.body.len() {
                    self.body = compressed;
                    return (self, true);
                }
            }
        }
        (self, false)
    }

    async fn send(self, stream: &mut (impl AsyncWriteExt + Unpin)) -> std::io::Result<()> {
        self.send_encoded(stream, "", false).await
    }

    async fn send_encoded(
        self,
        stream: &mut (impl AsyncWriteExt + Unpin),
        accept_encoding: &str,
        keep_alive: bool,
    ) -> std::io::Result<()> {
        let (this, gzipped) = self.maybe_gzip(accept_encoding);
        let reason = match this.status {
            200 => "OK",
            304 => "Not Modified",
            400 => "Bad Request",
            401 => "Unauthorized",
            403 => "Forbidden",
            404 => "Not Found",
            405 => "Method Not Allowed",
            409 => "Conflict",
            413 => "Content Too Large",
            429 => "Too Many Requests",
            431 => "Request Header Fields Too Large",
            _ => "Error",
        };
        let conn_hdr = if keep_alive {
            "Connection: keep-alive\r\nKeep-Alive: timeout=15, max=64\r\n"
        } else {
            "Connection: close\r\n"
        };
        let mut head = format!(
            "HTTP/1.1 {} {reason}\r\nContent-Type: {}\r\nContent-Length: {}\r\n{SECURITY_HEADERS}{conn_hdr}",
            this.status,
            this.mime,
            this.body.len()
        );
        if gzipped {
            head.push_str("Content-Encoding: gzip\r\nVary: Accept-Encoding\r\n");
        }
        match this.etag {
            Some(tag) if this.immutable => {
                head.push_str(&format!(
                    "Cache-Control: public, max-age=31536000, immutable\r\nETag: \"{tag}\"\r\n"
                ));
            }
            Some(tag) => {
                head.push_str(&format!("Cache-Control: no-cache\r\nETag: \"{tag}\"\r\n"));
            }
            None => head.push_str("Cache-Control: no-store\r\n"),
        }
        if let Some(cookie) = &this.cookie {
            head.push_str(&format!("Set-Cookie: {cookie}\r\n"));
        }
        head.push_str("\r\n");
        // Somebody who never reads must not keep one of the few places.
        let time = if this.body.len() > SMALL {
            BODY_TIME
        } else {
            HEAD_TIME
        };
        timeout(time, async {
            stream.write_all(head.as_bytes()).await?;
            stream.write_all(&this.body).await?;
            stream.flush().await?;
            if !keep_alive {
                stream.shutdown().await?;
            }
            Ok(())
        })
        .await
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))?
    }
}

impl From<RpcError> for Reply {
    fn from(e: RpcError) -> Self {
        let status = match e.code.as_str() {
            "CHAT_UNKNOWN" | "NO_PROJECT" => 404,
            "CHAT_RUNNING" => 409,
            "TOO_MANY" => 429,
            "NODE_UNREACHABLE" => 503,
            _ => 400,
        };
        Self::error(status, &e.code, &e.message)
    }
}

enum Head {
    Complete(Request),
    TooLarge,
    Gone,
}

async fn read_head(reader: &mut BufReader<TcpStream>) -> std::io::Result<Head> {
    let line = |read: std::io::Result<Option<String>>| match read {
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => Ok(Err(Head::TooLarge)),
        Err(e) => Err(e),
        Ok(None) => Ok(Err(Head::Gone)),
        Ok(Some(text)) => Ok(Ok(text)),
    };
    let first = match line(read_line_capped(reader, MAX_LINE).await)? {
        Ok(text) => text,
        Err(end) => return Ok(end),
    };
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("").to_owned();
    let target = parts.next().unwrap_or("/");
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let mut request = Request {
        method,
        path: path.to_owned(),
        query: parse_query(query),
        headers: BTreeMap::new(),
    };
    for _ in 0..=MAX_HEADERS {
        let text = match line(read_line_capped(reader, MAX_LINE).await)? {
            Ok(text) => text,
            Err(end) => return Ok(end),
        };
        let text = text.trim_end_matches(['\r', '\n']);
        if text.is_empty() {
            return Ok(Head::Complete(request));
        }
        if let Some((name, value)) = text.split_once(':') {
            let name = name.trim().to_ascii_lowercase();
            let value = value.trim();
            match request.headers.get_mut(&name) {
                // Two different lengths for one body are how requests are smuggled past a proxy.
                Some(_) if matches!(&*name, "content-length" | "transfer-encoding" | "host") => {
                    return Ok(Head::Gone);
                }
                Some(more) if name == "cookie" => {
                    more.push_str("; ");
                    more.push_str(value);
                }
                _ => {
                    request.headers.insert(name, value.to_owned());
                }
            }
        }
    }
    Ok(Head::TooLarge)
}

async fn read_body(
    reader: &mut BufReader<TcpStream>,
    request: &Request,
    limit: usize,
    time: Duration,
) -> std::io::Result<Result<Vec<u8>, Reply>> {
    if !request.header("transfer-encoding").is_empty() {
        return Ok(Err(Reply::error(400, "BAD_REQUEST", "Unsupported body.")));
    }
    let length: usize = match request.header("content-length") {
        "" => 0,
        text => match text.parse() {
            Ok(length) => length,
            Err(_) => return Ok(Err(Reply::error(400, "BAD_REQUEST", "Unsupported body."))),
        },
    };
    if length > limit {
        return Ok(Err(Reply::error(413, "TOO_LARGE", "This is too large.")));
    }
    let mut body = Vec::with_capacity(length.min(64 * 1024));
    let mut rest = reader.take(length as u64);
    timeout(time, rest.read_to_end(&mut body))
        .await
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))??;
    if body.len() < length {
        return Err(std::io::ErrorKind::UnexpectedEof.into());
    }
    Ok(Ok(body))
}

/// The only request that needs no paired device: Teams signs it instead.
async fn call_from_teams(
    mut reader: BufReader<TcpStream>,
    web: Arc<HubWeb>,
    request: &Request,
    id: String,
) -> std::io::Result<()> {
    let reply = if request.method == "POST" {
        match read_body(&mut reader, request, MAX_CALL, HEAD_TIME).await? {
            Ok(body) => {
                let signature = request.header("authorization").to_owned();
                tokio::task::spawn_blocking(move || match web.channels.get() {
                    Some(channels) => {
                        let (status, answer) = channels.from_teams(&id, &signature, &body);
                        Reply::json(status, &answer)
                    }
                    None => Reply::error(404, "NOT_FOUND", "Nothing is here."),
                })
                .await
                .unwrap_or_else(|_| Reply::error(500, "ERROR", "This did not work."))
            }
            Err(reply) => reply,
        }
    } else {
        Reply::error(405, "METHOD", "Not supported.")
    };
    reply.send(&mut reader.into_inner()).await
}

async fn handle(
    stream: TcpStream,
    from: IpAddr,
    web: Arc<HubWeb>,
    notes: broadcast::Sender<Note>,
    places: Arc<Places>,
    arrived: (Seat, Seat),
) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream);
    let mut arrived = Some(arrived);
    for served in 0..MAX_KEEPALIVE_REQS {
        let wait = if served == 0 {
            HEAD_TIME
        } else {
            KEEPALIVE_IDLE
        };
        let head = match timeout(wait, read_head(&mut reader)).await {
            Ok(Ok(head)) => head,
            Ok(Err(e)) => return Err(e),
            Err(_) if served > 0 => return Ok(()),
            Err(_) => return Err(std::io::Error::from(std::io::ErrorKind::TimedOut)),
        };
        let request = match head {
            Head::Complete(request) => request,
            Head::Gone => return Ok(()),
            Head::TooLarge => {
                let reply = Reply::error(431, "TOO_LARGE", "This request is too large.");
                return reply.send(reader.get_mut()).await;
            }
        };
        let wants_keep_alive = served + 1 < MAX_KEEPALIVE_REQS
            && request
                .header("connection")
                .split(',')
                .any(|part| part.trim().eq_ignore_ascii_case("keep-alive"));
        // Whoever sent a whole request makes room at the door.
        let from_teams = request.path.strip_prefix("/in/teams/");
        let device = request
            .cookie(&web.cookie_name())
            .and_then(|cookie| web.device(cookie));
        let place = match &device {
            _ if from_teams.is_some() => places.take("teams".into(), MAX_TEAMS),
            Some(device) if request.path == "/api/events" => {
                places.take(format!("page {}", device.id), MAX_PAGES)
            }
            Some(device) => places.take(format!("call {}", device.id), MAX_CALLS),
            None => places.take("stranger".into(), MAX_STRANGERS),
        };
        arrived.take();
        let Some(_seat) = place else {
            let reply = Reply::error(503, "BUSY", "Too many open pages. Close some of them.");
            return reply.send(reader.get_mut()).await;
        };
        if let Some(id) = from_teams {
            return call_from_teams(reader, web, &request, id.to_owned()).await;
        }
        if !web.is_our_name(request.header("host")) {
            let reply = Reply::error(
                421,
                "WRONG_NAME",
                "This name is not set as the address of this page. The owner can change that in the editor.",
            );
            return reply.send(reader.get_mut()).await;
        }
        if !request.path.starts_with("/api/") {
            if request.method != "GET" {
                let reply = Reply::error(405, "METHOD", "Not supported.");
                return reply.send(reader.get_mut()).await;
            }
            let has_body_headers = !request.header("content-length").is_empty()
                || !request.header("transfer-encoding").is_empty();
            let ae = request.header("accept-encoding").to_owned();
            let reply = static_file(&request);
            let keep = wants_keep_alive && !has_body_headers && reply.status < 400;
            reply.send_encoded(reader.get_mut(), &ae, keep).await?;
            if !keep {
                return Ok(());
            }
            continue;
        }
        let post = request.method == "POST";
        if !post && request.method != "GET" {
            let reply = Reply::error(405, "METHOD", "Not supported.");
            return reply.send(reader.get_mut()).await;
        }
        if post && !request.is_from_our_page() {
            let reply = Reply::error(403, "ORIGIN", "This request came from another web page.");
            return reply.send(reader.get_mut()).await;
        }
        let pairing = post && request.path == "/api/pair";
        if device.is_none() && !pairing {
            let reply = Reply::error(401, "NOT_PAIRED", "This device is not paired.");
            return reply.send(reader.get_mut()).await;
        }
        if let (Some(device), "/api/events") = (&device, request.path.as_str()) {
            let chat = request.query.get("chat").cloned();
            return follow(reader.into_inner(), web, notes, device.clone(), chat).await;
        }
        let limit =
            if request.path.ends_with("/files") && device.as_ref().is_some_and(Device::is_owner) {
                MAX_FILE
            } else {
                MAX_BODY
            };
        let time = if limit == MAX_FILE {
            BODY_TIME
        } else {
            HEAD_TIME
        };
        let body = match read_body(&mut reader, &request, limit, time).await? {
            Ok(body) => body,
            Err(reply) => return reply.send(reader.get_mut()).await,
        };
        let ae = request.header("accept-encoding").to_owned();
        let web_call = Arc::clone(&web);
        let reply = tokio::task::spawn_blocking(move || {
            // The owner may have removed the device, or taken a chat back, while the request came in.
            let device = device.and_then(|device| web_call.still_there(&device.id));
            let answered = match device {
                _ if pairing => pair(&web_call, from, &request, &body),
                Some(device) => api(&web_call, &device, &request, body),
                None => return Reply::error(401, "NOT_PAIRED", "This device is not paired."),
            };
            answered.unwrap_or_else(|reply| reply)
        })
        .await
        .unwrap_or_else(|_| Reply::error(500, "INTERNAL", "Something went wrong on the hub."));
        let keep = wants_keep_alive && reply.status < 400;
        reply.send_encoded(reader.get_mut(), &ae, keep).await?;
        if !keep {
            return Ok(());
        }
    }
    Ok(())
}

fn static_file(request: &Request) -> Reply {
    if request.method != "GET" {
        return Reply::error(405, "METHOD", "Not supported.");
    }
    let path = match request.path.as_str() {
        "/" => "/index.html",
        path => path,
    };
    let Some((_, mime, tag, body, pre_gzip)) = ASSETS.iter().find(|(name, ..)| *name == path)
    else {
        return Reply::error(404, "NOT_FOUND", "Not found.");
    };
    let known = request.header("if-none-match").trim_matches('"') == *tag;
    let immutable =
        path != "/index.html" && request.query.get("v").is_some_and(|v| v.as_str() == *tag);
    Reply {
        status: if known { 304 } else { 200 },
        mime,
        body: if known { Vec::new() } else { body.to_vec() },
        pre_gzip: if known { None } else { *pre_gzip },
        cookie: None,
        etag: Some(tag),
        immutable,
    }
}

fn read<T: DeserializeOwned>(body: &[u8]) -> Result<T, Reply> {
    serde_json::from_slice(body)
        .map_err(|e| Reply::error(400, "BAD_REQUEST", &format!("Unreadable request: {e}")))
}

fn done(value: Result<Value, RpcError>) -> Result<Reply, Reply> {
    Ok(Reply::json(200, &value?))
}

#[derive(Deserialize)]
struct PairBody {
    code: String,
    #[serde(default)]
    name: String,
}

fn cookie_line(web: &HubWeb, request: &Request, value: &str, age: u64) -> String {
    // Set by a proxy on this computer that adds the encryption, such as `tailscale serve`.
    let secure = if request.header("x-forwarded-proto") == "https" {
        "; Secure"
    } else {
        ""
    };
    format!(
        "{}={value}; Path=/; Max-Age={age}; HttpOnly; SameSite=Strict{secure}",
        web.cookie_name()
    )
}

fn pair(web: &HubWeb, from: IpAddr, request: &Request, body: &[u8]) -> Result<Reply, Reply> {
    // Behind a proxy on this computer, the last address in this header is the one the proxy saw.
    let said = request.header("x-forwarded-for").rsplit(',').next();
    let from = said
        .filter(|_| from.is_loopback())
        .and_then(|ip| ip.trim().parse().ok())
        .unwrap_or(from);
    let body: PairBody = read(body)?;
    let (device, cookie) = web.pair(from, &body.code, &body.name)?;
    let mut reply = Reply::json(200, &me(&device));
    reply.cookie = Some(cookie_line(web, request, &cookie, COOKIE_AGE));
    Ok(reply)
}

fn me(device: &Device) -> Value {
    json!({
        "device": { "id": device.id, "name": device.name, "role": device.role },
        "host": if device.role == Role::Guest { String::new() } else { crate::node_info::host_name() },
        "version": env!("CARGO_PKG_VERSION"),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Choice {
    agent: String,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    model_id: Option<String>,
    #[serde(default)]
    model_label: Option<String>,
    #[serde(default)]
    effort: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendBody {
    id: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    steer: bool,
    #[serde(default)]
    choice: Option<Choice>,
    #[serde(default)]
    permission_mode: Option<PermissionMode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewBody {
    chat_id: String,
    #[serde(default)]
    project: Option<String>,
    #[serde(flatten)]
    message: SendBody,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnswerBody {
    action_id: String,
    answers: BTreeMap<String, AnswerValue>,
}

#[derive(Deserialize)]
struct SuggestBody {
    text: String,
}

#[derive(Deserialize)]
struct DecideBody {
    id: String,
    accept: bool,
    #[serde(default)]
    text: Option<String>,
}

#[derive(Deserialize)]
struct UpdateBody {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    archived: Option<bool>,
    #[serde(default)]
    paused: Option<bool>,
    #[serde(default)]
    remove: Option<Vec<String>>,
    #[serde(default)]
    edit: Option<BTreeMap<String, String>>,
}

impl SendBody {
    fn into_params(self, chat_id: &str, device: &Device) -> Result<SendParams, Reply> {
        // Asking less than "auto" is a decision for the computer the chat was started on.
        if self.permission_mode == Some(PermissionMode::FullAccess) {
            return Err(Reply::error(
                403,
                "EDITOR_ONLY",
                "Full access can only be given in the editor.",
            ));
        }
        let mut params = SendParams {
            chat_id: chat_id.to_owned(),
            id: self.id,
            text: self.text,
            attachments: self.files,
            steer: self.steer,
            permission_mode: self.permission_mode,
            from: Some(device.name.clone()),
            ..SendParams::default()
        };
        if let Some(choice) = self.choice {
            params.agent = Some(choice.agent);
            params.model = choice.model;
            params.model_id = choice.model_id;
            params.model_label = choice.model_label;
            params.effort = choice.effort;
        }
        Ok(params)
    }
}

fn api(web: &HubWeb, device: &Device, request: &Request, body: Vec<u8>) -> Result<Reply, Reply> {
    let post = request.method == "POST";
    let owner = || {
        if device.is_owner() {
            Ok(())
        } else {
            Err(Reply::error(
                403,
                "NOT_ALLOWED",
                "Only the owner can do this.",
            ))
        }
    };
    let missing = || Reply::error(404, "NOT_FOUND", "Not found.");
    match (post, request.path.as_str()) {
        (false, "/api/me") => {
            let mut reply = Reply::json(200, &me(device));
            // Browsers forget a cookie after 400 days; every visit starts that anew.
            if let Some(cookie) = request.cookie(&web.cookie_name()) {
                reply.cookie = Some(cookie_line(web, request, cookie, COOKIE_AGE));
            }
            return Ok(reply);
        }
        (true, "/api/signout") => {
            web.forget(&device.id)?;
            let mut reply = Reply::json(200, &json!({ "ok": true }));
            reply.cookie = Some(cookie_line(web, request, "", 0));
            return Ok(reply);
        }
        (false, "/api/new") => {
            owner()?;
            return Ok(Reply::json(200, &choices(web)?));
        }
        (false, "/api/server") if device.role != Role::Guest => {
            return Ok(Reply::json(200, &server_view(web)));
        }
        // Apart from the rest, because asking every tool can take seconds.
        (false, "/api/tools") if device.role != Role::Guest => {
            return Ok(Reply::json(200, &tools_state(web)));
        }
        (true, "/api/chats") => {
            owner()?;
            return new_chat(web, device, read(&body)?);
        }
        (false, "/api/workspace") => {
            owner()?;
            let chat = request.query.get("chat").map(String::as_str);
            return Ok(Reply::json(
                200,
                &web.code.shelf.workspace_web_snapshot(chat, &device.id),
            ));
        }
        (true, "/api/workspace/queue") => {
            owner()?;
            let patch: QueuePatch = read(&body)?;
            let mirror_chat = patch.chat_id.clone();
            let mirror_paused = patch.paused;
            let mirror_remove: Vec<String> = patch
                .turns
                .iter()
                .filter(|t| t.deleted)
                .map(|t| t.id.clone())
                .collect();
            let mirror_edit: BTreeMap<String, String> = patch
                .turns
                .iter()
                .filter(|t| !t.deleted && !t.text.is_empty())
                .map(|t| (t.id.clone(), t.text.clone()))
                .collect();
            let out = web.code.shelf.workspace_put(WorkspacePut {
                computer: device.id.clone(),
                device: device.name.clone(),
                queues: vec![patch],
                ..WorkspacePut::default()
            })?;
            // Also mirror queue mutations onto hub-hosted chats when present.
            if web.chats.exists(&mirror_chat).unwrap_or(false)
                && (mirror_paused.is_some() || !mirror_remove.is_empty() || !mirror_edit.is_empty())
            {
                let _ = web.chats.update(UpdateParams {
                    chat_id: mirror_chat,
                    paused: mirror_paused,
                    remove: (!mirror_remove.is_empty()).then_some(mirror_remove),
                    edit: (!mirror_edit.is_empty()).then_some(mirror_edit),
                    ..UpdateParams::default()
                });
            }
            return Ok(Reply::json(200, &out));
        }
        (true, "/api/workspace/draft") => {
            owner()?;
            let patch: DraftPatch = read(&body)?;
            return done(web.code.shelf.workspace_put(WorkspacePut {
                computer: device.id.clone(),
                device: device.name.clone(),
                drafts: vec![patch],
                ..WorkspacePut::default()
            }));
        }
        (true, "/api/workspace/scheduler") => {
            owner()?;
            let patch: SchedulerPatch = read(&body)?;
            return done(web.code.shelf.workspace_put(WorkspacePut {
                computer: device.id.clone(),
                device: device.name.clone(),
                scheduler: Some(patch),
                ..WorkspacePut::default()
            }));
        }
        (true, "/api/workspace/presence") => {
            owner()?;
            let patch: PresencePatch = read(&body)?;
            return done(web.code.shelf.workspace_put(WorkspacePut {
                computer: device.id.clone(),
                device: device.name.clone(),
                presence: Some(patch),
                ..WorkspacePut::default()
            }));
        }
        _ => {}
    }
    let rest = request
        .path
        .strip_prefix("/api/chats/")
        .ok_or_else(missing)?;
    let (chat_id, what) = rest.split_once('/').unwrap_or((rest, ""));
    let chat_id = percent_decode(chat_id, false);
    if !device.sees(&chat_id) {
        // The same answer as for a chat that does not exist.
        return Err(missing());
    }
    match (post, what) {
        (false, "") => {
            let last = request
                .query
                .get("last")
                .and_then(|n| n.parse().ok())
                .unwrap_or(LAST_MESSAGES);
            let got = web.chats.get(&GetParams {
                chat_id,
                have: None,
                last: Some(last),
            })?;
            return Ok(Reply::json(200, &chat_view(device, &got)));
        }
        (false, "changes") if device.role != Role::Guest => {
            return done(web.code.diff(ChatParams {
                chat_id,
                have: Vec::new(),
                inline: false,
            }))
        }
        (true, "suggest") if device.role != Role::Viewer => {
            let body: SuggestBody = read(&body)?;
            return done(web.chats.suggest(SuggestParams {
                id: None,
                chat_id,
                text: body.text,
                from: device.name.clone(),
                device: Some(device.id.clone()),
            }));
        }
        (true, _) => owner()?,
        _ => return Err(missing()),
    }
    match what {
        "send" => {
            let params = read::<SendBody>(&body)?.into_params(&chat_id, device)?;
            // A chat only starts through `/api/chats`; here it has to exist.
            if !web.chats.exists(&chat_id)? {
                return Err(Reply::error(
                    404,
                    "CHAT_UNKNOWN",
                    "This chat does not exist on this computer.",
                ));
            }
            let sent = web.chats.send(params)?;
            Ok(Reply::json(200, &json!({ "state": sent.state })))
        }
        "stop" => done(web.chats.stop(&chat_id)),
        "approve" => {
            let answer: RespondApprovalCommand = read(&body)?;
            done(web.chats.approve(ApproveParams {
                chat_id,
                by: Some(device.name.clone()),
                answer,
            }))
        }
        "answer" => {
            let body: AnswerBody = read(&body)?;
            done(web.chats.answer(AnswerParams {
                chat_id,
                action_id: body.action_id,
                answers: body.answers,
            }))
        }
        "decide" => {
            let body: DecideBody = read(&body)?;
            done(web.chats.decide(DecideParams {
                chat_id,
                id: body.id,
                accept: body.accept,
                text: body.text,
                by: Some(device.name.clone()),
            }))
        }
        "update" => {
            let body: UpdateBody = read(&body)?;
            done(web.chats.update(UpdateParams {
                chat_id,
                title: body.title,
                archived: body.archived,
                paused: body.paused,
                remove: body.remove,
                edit: body.edit,
                ..UpdateParams::default()
            }))
        }
        "files" => {
            let name = request.query.get("name").cloned().unwrap_or_default();
            let upload = web.code.store(&body)?;
            done(web.code.attach(AttachParams {
                chat_id,
                name,
                upload,
            }))
        }
        _ => Err(missing()),
    }
}

/// How the computer under the agents is doing.
fn server_view(web: &HubWeb) -> Value {
    let mut view = health(&web.chats, &web.code, web.since);
    if let Some((used, max)) = memory_mb() {
        view["memoryMb"] = json!(used);
        view["maxMemoryMb"] = json!(max);
        if used * 10 >= max * 9 {
            view["ok"] = json!(false);
            if let Some(problems) = view["problems"].as_array_mut() {
                problems.push(json!("Memory is almost full."));
            }
        }
    }
    view
}

fn tools_state(web: &HubWeb) -> Value {
    let tools: Vec<Value> = web
        .tools
        .get(false)
        .iter()
        .map(|t| json!({ "agent": t.agent, "version": t.version, "signedIn": t.signed_in }))
        .collect();
    json!({ "tools": tools })
}

/// What a new chat can start with: projects that were sent here, and the models used here before.
fn choices(web: &HubWeb) -> Result<Value, Reply> {
    let projects: Vec<Value> = web
        .code
        .projects()
        .iter()
        .map(|p| json!({ "project": p.choice(), "name": p.name, "updatedAt": p.updated_at }))
        .collect();
    let tools: Vec<Value> = web
        .tools
        .get(false)
        .iter()
        .filter(|t| t.agent != "gh")
        .map(|t| json!({ "agent": t.agent, "signedIn": t.signed_in, "models": t.models }))
        .collect();
    Ok(json!({ "projects": projects, "tools": tools, "used": web.chats.used_models()? }))
}

fn new_chat(web: &HubWeb, device: &Device, body: NewBody) -> Result<Reply, Reply> {
    let chat_id = body.chat_id;
    let mut params = body.message.into_params(&chat_id, device)?;
    if params.agent.is_none() {
        return Err(Reply::error(400, "NO_AGENT", "Choose an agent."));
    }
    let fresh = web.code.place(&chat_id).is_none() && !web.chats.exists(&chat_id)?;
    let begin = || {
        let Some(key) = body.project.as_deref().filter(|p| !p.is_empty()) else {
            return web.chats.send(params);
        };
        // The same request twice, after a lost answer, finds its own folder again. An agent may work in it already.
        let place = match web.code.place(&chat_id) {
            Some(place) if std::path::Path::new(&place.dir).is_dir() => place,
            _ => web.code.prepare_known(&chat_id, key)?,
        };
        params.cwd = Some(place.dir);
        web.chats.open(OpenParams {
            chat_id: chat_id.clone(),
            project: Some(place.name),
            ..OpenParams::default()
        })?;
        web.chats.send(params)
    };
    let sent = begin().inspect_err(|_| {
        // Nothing began, so no empty chat and no folder stay behind.
        if fresh {
            let _ = web.chats.delete(&chat_id);
            let _ = web.code.remove(&ChatParams {
                chat_id: chat_id.clone(),
                have: Vec::new(),
                inline: false,
            });
            let _ = web.code.erase(&chat_id);
        }
    })?;
    Ok(Reply::json(
        200,
        &json!({ "chatId": chat_id, "state": sent.state }),
    ))
}

// --- What a device gets to see -------------------------------------------------------------------

fn short(text: &str, limit: usize) -> String {
    let mut chars = text.char_indices();
    match chars.nth(limit) {
        None => text.to_owned(),
        Some((at, _)) => format!("{}\n…", &text[..at]),
    }
}

fn file_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// Copies the listed fields that exist.
fn pick(from: &Value, keys: &[&str]) -> Map<String, Value> {
    keys.iter()
        .filter_map(|key| Some(((*key).to_owned(), from.get(key)?.clone())))
        .collect()
}

fn tool_view(tool: &Value, guest: bool) -> Value {
    if guest {
        // A guest sees that a step happened, not the command or what it printed.
        return Value::Object(pick(tool, &["name", "done", "error", "offset"]));
    }
    let mut view = pick(
        tool,
        &[
            "name", "title", "command", "file", "done", "error", "exitCode", "offset",
        ],
    );
    for (key, limit) in [
        ("output", OUTPUT_CHARS),
        ("diff", DIFF_CHARS),
        ("command", OUTPUT_CHARS),
    ] {
        if let Some(text) = tool
            .get(key)
            .and_then(Value::as_str)
            .filter(|t| !t.is_empty())
        {
            view.insert(key.into(), json!(short(text, limit)));
        }
    }
    Value::Object(view)
}

fn tools_view(message: &Value, guest: bool) -> Vec<Value> {
    message
        .get("tools")
        .and_then(Value::as_array)
        .map(|tools| tools.iter().map(|t| tool_view(t, guest)).collect())
        .unwrap_or_default()
}

/// Messages of the tools can name folders of the owner's computer.
const GUEST_ERROR: &str = "The agent stopped with an error.";

fn message_view(message: &Value, guest: bool) -> Value {
    let mut view = pick(
        message,
        &[
            "id",
            "role",
            "text",
            "at",
            "agent",
            "modelLabel",
            "from",
            "error",
            "steer",
            "inProgress",
            "interrupted",
            "durationMs",
        ],
    );
    if guest && view.contains_key("error") {
        view.insert("error".into(), json!(GUEST_ERROR));
    }
    let tools = tools_view(message, guest);
    if !tools.is_empty() {
        view.insert("tools".into(), json!(tools));
    }
    if let Some(files) = message.get("attachments").and_then(Value::as_array) {
        let names: Vec<&str> = files
            .iter()
            .filter_map(|f| f.as_str().or_else(|| f.get("path")?.as_str()))
            .map(file_name)
            // The first part of the stored name only keeps names apart.
            .map(|n| n.split_once('-').map_or(n, |(_, name)| name))
            .collect();
        view.insert("files".into(), json!(names));
    }
    Value::Object(view)
}

fn chat_view(device: &Device, got: &Value) -> Value {
    let guest = device.role == Role::Guest;
    let doc = &got["chat"];
    let mut view = pick(doc, &["id", "title", "agent", "modelLabel", "archived"]);
    // Guests see what they suggested themselves, not what others did.
    let suggestions: Vec<Value> = doc["suggestions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| !guest || s["device"] == json!(device.id))
        .map(|s| Value::Object(pick(s, &["id", "text", "from", "at"])))
        .collect();
    view.insert("suggestions".into(), json!(suggestions));
    let messages: Vec<Value> = doc["messages"]
        .as_array()
        .map(|all| all.iter().map(|m| message_view(m, guest)).collect())
        .unwrap_or_default();
    view.insert("messages".into(), json!(messages));
    view.insert("total".into(), got["total"].clone());
    view.insert("rev".into(), got["rev"].clone());
    view.insert("running".into(), got["running"].clone());
    if !guest {
        view.extend(pick(
            doc,
            &[
                "project",
                "permissionMode",
                "queuePaused",
                "queueNote",
                "queueError",
            ],
        ));
        let queue: Vec<Value> = doc["queue"]
            .as_array()
            .map(|all| {
                all.iter()
                    .map(|m| Value::Object(pick(m, &["id", "text", "from", "hold", "at"])))
                    .collect()
            })
            .unwrap_or_default();
        view.insert("queue".into(), json!(queue));
        view.insert("hasCode".into(), json!(!got["place"].is_null()));
    }
    Value::Object(view)
}

fn list_view(web: &HubWeb, device: &Device) -> Value {
    let guest = device.role == Role::Guest;
    let cards: Vec<Value> = web
        .chats
        .list()
        .unwrap_or_default()
        .into_iter()
        .filter(|card| device.sees(&card.id))
        .filter_map(|mut card| {
            if guest {
                card.project = None;
                card.queued = 0;
                card.suggestions = 0;
                card.permission_mode = None;
                card.queue_error = None;
                card.error = None;
            }
            serde_json::to_value(card).ok()
        })
        .collect();
    json!({ "chats": cards })
}

/// What every agent is doing right now. Guests never get this: it names commands and files.
fn now_view(web: &HubWeb, device: &Device) -> Value {
    let chats: Vec<Value> = web
        .chats
        .working()
        .into_iter()
        .filter(|id| device.sees(id))
        .filter_map(|id| {
            let live = web.chats.live(&id)?;
            Some(doing(&id, &live))
        })
        .collect();
    json!(chats)
}

fn doing(chat_id: &str, live: &Live) -> Value {
    let tools = live.reply["tools"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let is = |tool: &Value, key: &str| tool[key] == json!(true);
    let step = tools.iter().rfind(|t| !is(t, "done")).map(|tool| {
        let mut step = pick(tool, &["name", "title", "file"]);
        if let Some(command) = tool["command"].as_str().filter(|c| !c.is_empty()) {
            step.insert("command".into(), json!(short(command, STEP_CHARS)));
        }
        step
    });
    let said = live.reply["text"]
        .as_str()
        .and_then(|text| text.split("\n\n").filter(|p| !p.trim().is_empty()).last())
        .map(|part| short(part.trim(), STEP_CHARS));
    json!({
        "id": chat_id,
        "agent": live.agent,
        "startedAt": live.started_at,
        // To ten seconds, so that a busy agent alone is no news.
        "heardAt": live.heard_at / 10_000 * 10_000,
        "steps": tools.len(),
        "failed": tools.iter().filter(|t| is(t, "done") && is(t, "error")).count(),
        "step": step,
        "said": said,
        "waiting": live.waiting.iter().map(waiting_view).collect::<Vec<_>>(),
    })
}

// --- Following along -------------------------------------------------------------------------------

/// What this page was last told about the running reply.
#[derive(Default)]
struct Told {
    turn: String,
    text: String,
    tools: Vec<Value>,
    rest: Value,
}

impl Told {
    /// Only what is new since the last call.
    fn update(&mut self, live: &Live, guest: bool) -> Option<Value> {
        let mut news = Map::new();
        if self.turn != live.turn_id {
            *self = Self {
                turn: live.turn_id.clone(),
                ..Self::default()
            };
            news.insert("fresh".into(), json!(true));
        }
        let text = live.reply["text"].as_str().unwrap_or("");
        if text != self.text {
            match text.strip_prefix(self.text.as_str()) {
                Some(more) if !self.text.is_empty() => news.insert("append".into(), json!(more)),
                _ => news.insert("text".into(), json!(text)),
            };
            text.clone_into(&mut self.text);
        }
        let tools = tools_view(&live.reply, guest);
        let changed: Vec<Value> = tools
            .iter()
            .enumerate()
            .filter(|(at, tool)| self.tools.get(*at) != Some(tool))
            .map(|(at, tool)| json!([at, tool]))
            .collect();
        if !changed.is_empty() {
            news.insert("tools".into(), json!(changed));
        }
        self.tools = tools;
        let thought = live.reply["thoughts"]
            .as_array()
            .and_then(|all| all.last()?.as_str())
            .filter(|_| !guest)
            .map(|t| {
                let from = t.chars().count().saturating_sub(600);
                t.chars().skip(from).collect::<String>()
            });
        let waiting: Vec<Value> = if guest {
            Vec::new()
        } else {
            live.waiting.iter().map(waiting_view).collect()
        };
        let error = match &live.reply["error"] {
            Value::Null => Value::Null,
            _ if guest => json!(GUEST_ERROR),
            error => error.clone(),
        };
        let rest = json!({ "thought": thought, "waiting": waiting, "error": error });
        if rest != self.rest {
            for (key, value) in rest.as_object().into_iter().flatten() {
                if self.rest.get(key) != Some(value) {
                    news.insert(key.clone(), value.clone());
                }
            }
            self.rest = rest;
        }
        if news.is_empty() {
            return None;
        }
        news.insert("turnId".into(), json!(live.turn_id));
        news.insert("agent".into(), json!(live.agent));
        news.insert("startedAt".into(), json!(live.started_at));
        Some(Value::Object(news))
    }
}

fn waiting_view(ask: &Value) -> Value {
    let mut view = pick(
        ask,
        &[
            "type",
            "actionId",
            "tool",
            "description",
            "command",
            "file",
            "canAlwaysAllow",
            "options",
            "questions",
        ],
    );
    if let Some(text) = ask.get("preview").and_then(Value::as_str) {
        view.insert("preview".into(), json!(short(text, DIFF_CHARS)));
    }
    Value::Object(view)
}

struct Page {
    device: Device,
    chat: Option<String>,
    told: Told,
    /// The chat as it was sent last.
    shown: Option<Value>,
    list: Option<Value>,
    now: Option<Value>,
    workspace: Option<Value>,
}

#[derive(Default, Clone, Copy)]
struct Due {
    list: bool,
    /// What every agent is doing, for a page that shows no single chat.
    now: bool,
    chat: bool,
    live: bool,
    workspace: bool,
}

impl Page {
    /// The events to send now. `None`: the device was removed.
    fn events(&mut self, web: &HubWeb, due: Due) -> Option<String> {
        let mut out = String::new();
        let mut add = |name: &str, value: &Value| {
            out.push_str(&format!("event: {name}\ndata: {value}\n\n"));
        };
        self.device = web.still_there(&self.device.id)?;
        if due.workspace && self.device.is_owner() {
            let ws = web
                .code
                .shelf
                .workspace_web_snapshot(self.chat.as_deref(), &self.device.id);
            if self.workspace.as_ref() != Some(&ws) {
                add("workspace", &ws);
                self.workspace = Some(ws);
            }
        }
        if due.list {
            let list = list_view(web, &self.device);
            if self.list.as_ref() != Some(&list) {
                add("chats", &list);
                self.list = Some(list);
            }
        }
        let Some(chat_id) = self.chat.clone() else {
            if due.now && self.device.role != Role::Guest {
                let now = now_view(web, &self.device);
                if self.now.as_ref() != Some(&now) {
                    // The time of this computer, for a phone whose clock is wrong.
                    add("now", &json!({ "at": now_unix_ms(), "chats": now }));
                    self.now = Some(now);
                }
            }
            return Some(out);
        };
        if !self.device.sees(&chat_id) {
            self.chat = None;
            add("gone", &json!({ "chatId": chat_id }));
            return Some(out);
        }
        if due.chat {
            let got = web.chats.get(&GetParams {
                chat_id: chat_id.clone(),
                have: None,
                last: Some(LAST_MESSAGES),
            });
            match got {
                // Also asked after too much news at once, which can come from chats this device does not see.
                Ok(got) => {
                    let view = chat_view(&self.device, &got);
                    if self.shown.as_ref() != Some(&view) {
                        add("chat", &view);
                        self.shown = Some(view);
                        self.told = Told::default();
                    }
                }
                Err(_) => add("gone", &json!({ "chatId": chat_id })),
            }
        }
        if due.chat || due.live {
            if let Some(live) = web.chats.live(&chat_id) {
                if let Some(news) = self.told.update(&live, self.device.role == Role::Guest) {
                    add("live", &news);
                }
            }
        }
        Some(out)
    }
}

async fn follow(
    stream: TcpStream,
    web: Arc<HubWeb>,
    notes: broadcast::Sender<Note>,
    device: Device,
    chat: Option<String>,
) -> std::io::Result<()> {
    let (mut from_page, mut to_page) = stream.into_split();
    to_page
        .write_all(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\n\
                 Cache-Control: no-store\r\nX-Accel-Buffering: no\r\nConnection: close\r\n{SECURITY_HEADERS}\r\nretry: 1500\n\n"
            )
            .as_bytes(),
        )
        .await?;
    let mut notes = notes.subscribe();
    let mut page = Page {
        device,
        chat,
        told: Told::default(),
        shown: None,
        list: None,
        now: None,
        workspace: None,
    };
    let mut due = Due {
        list: true,
        now: true,
        chat: true,
        live: true,
        workspace: true,
    };
    let mut last = Instant::now();
    let mut looked = Instant::now();
    let mut last_list: Option<Instant> = None;
    let mut wait = Duration::ZERO;
    let mut silent = [0u8; 256];
    loop {
        tokio::select! {
            note = notes.recv() => {
                match note {
                    // Not even the moment something happens elsewhere is anything for a guest.
                    Ok(Note::Chat(id) | Note::Live(id, _)) if !page.device.sees(&id) => {}
                    Ok(Note::Chat(id)) => {
                        due.list = true;
                        due.now |= page.chat.is_none();
                        due.chat |= page.chat.as_deref() == Some(&*id);
                    }
                    Ok(Note::Live(id, asks)) => {
                        due.list |= asks;
                        due.now |= page.chat.is_none();
                        due.live |= page.chat.as_deref() == Some(&*id);
                    }
                    Ok(Note::Workspace) => {
                        due.workspace = true;
                    }
                    Ok(Note::All) | Err(broadcast::error::RecvError::Lagged(_)) => {
                        due = Due { list: true, now: true, chat: true, live: true, workspace: true };
                    }
                    Err(broadcast::error::RecvError::Closed) => return Ok(()),
                }
                wait = if due.chat || due.live || due.workspace {
                    FLUSH.saturating_sub(looked.elapsed())
                } else if due.list || due.now {
                    last_list.map_or(Duration::ZERO, |at| LIST_FLUSH.saturating_sub(at.elapsed()))
                } else {
                    KEEPALIVE.saturating_sub(last.elapsed())
                };
                continue;
            }
            // The page never writes here: anything but silence means it is gone.
            _ = from_page.read(&mut silent) => return Ok(()),
            () = tokio::time::sleep(wait) => {}
        }
        let slow = last_list.is_none_or(|at| at.elapsed() >= LIST_FLUSH);
        let now = Due {
            list: due.list && slow,
            now: due.now && slow,
            ..due
        };
        due = Due {
            list: due.list && !slow,
            now: due.now && !slow,
            ..Due::default()
        };
        if now.list || now.now {
            last_list = Some(Instant::now());
        }
        let web = Arc::clone(&web);
        let (back, text) = tokio::task::spawn_blocking(move || {
            let text = page.events(&web, now);
            (page, text)
        })
        .await
        .map_err(std::io::Error::other)?;
        page = back;
        looked = Instant::now();
        let ended = text.is_none();
        let text = match text {
            None => "event: signedout\ndata: {}\n\n".to_owned(),
            Some(text) if text.is_empty() && last.elapsed() < KEEPALIVE => {
                wait = if due.list || due.now {
                    LIST_FLUSH
                } else {
                    KEEPALIVE.saturating_sub(last.elapsed())
                };
                continue;
            }
            Some(text) if text.is_empty() => ": still here\n\n".to_owned(),
            Some(text) => text,
        };
        timeout(KEEPALIVE, to_page.write_all(text.as_bytes()))
            .await
            .map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))??;
        if ended {
            return to_page.shutdown().await;
        }
        last = Instant::now();
        wait = if due.list || due.now {
            LIST_FLUSH
        } else {
            KEEPALIVE
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn live(text: &str, tools: Value) -> Live {
        Live {
            turn_id: "t".into(),
            agent: "claude".into(),
            started_at: 1,
            heard_at: 12_345,
            reply: json!({ "text": text, "tools": tools }),
            waiting: vec![
                json!({ "type": "approval_required", "actionId": "a", "command": "rm x" }),
            ],
        }
    }

    #[test]
    fn a_page_gets_only_what_is_new() {
        let mut told = Told::default();
        let tool = |done: bool| json!([{ "name": "Bash", "command": "ls /secret", "done": done }]);
        let first = told.update(&live("one", tool(false)), false).unwrap();
        assert_eq!(first["text"], "one");
        assert_eq!(first["waiting"][0]["command"], "rm x");
        assert!(told.update(&live("one", tool(false)), false).is_none());
        let next = told.update(&live("one two", tool(true)), false).unwrap();
        assert_eq!(next["append"], " two");
        assert_eq!(next["tools"][0][0], 0);
        assert!(next.get("waiting").is_none());
        // A corrected text is sent whole.
        let other = told.update(&live("three", tool(true)), false).unwrap();
        assert_eq!(other["text"], "three");
    }

    #[test]
    fn a_guest_gets_no_commands_files_or_questions() {
        let news = Told::default()
            .update(
                &live(
                    "hi",
                    json!([{ "name": "Bash", "command": "ls /secret", "output": "key" }]),
                ),
                true,
            )
            .unwrap()
            .to_string();
        assert!(!news.contains("secret") && !news.contains("key") && !news.contains("rm x"));
        let view = message_view(
            &json!({ "id": "1", "role": "user", "text": "look", "prompt": "hidden text",
                     "attachments": ["/home/me/.clanker/x/abcd1234-photo.png"] }),
            true,
        );
        assert_eq!(view["files"][0], "photo.png");
        assert!(!view.to_string().contains("hidden") && !view.to_string().contains("/home"));
    }

    #[test]
    fn the_overview_says_what_an_agent_does_now() {
        let got = doing(
            "c",
            &live(
                "I look.\n\nNow the build.",
                json!([
                    { "name": "Bash", "command": "npm test", "done": true, "error": true, "output": "long" },
                    { "name": "Bash", "command": "npm run build" },
                ]),
            ),
        );
        assert_eq!(got["step"]["command"], "npm run build");
        assert_eq!(got["said"], "Now the build.");
        assert_eq!((&got["steps"], &got["failed"]), (&json!(2), &json!(1)));
        assert_eq!(got["heardAt"], 10_000);
        assert_eq!(got["waiting"][0]["command"], "rm x");
        assert!(!got.to_string().contains("long"));
        // Between two steps there is none.
        assert!(doing("c", &live("", json!([{ "done": true }])))["step"].is_null());
    }

    #[test]
    fn long_output_is_cut_between_characters() {
        assert_eq!(short("äöü", 2), "äö\n…");
        assert_eq!(short("äöü", 3), "äöü");
    }

    #[test]
    fn another_web_page_cannot_send_requests() {
        let mut request = Request {
            method: "POST".into(),
            path: "/api/chats/a/send".into(),
            query: BTreeMap::new(),
            headers: BTreeMap::from([("host".into(), "100.64.0.1:8377".into())]),
        };
        assert!(!request.is_from_our_page());
        request.headers.insert("x-clanker".into(), "1".into());
        request
            .headers
            .insert("origin".into(), "http://100.64.0.1:8377".into());
        assert!(request.is_from_our_page());
        request
            .headers
            .insert("origin".into(), "http://evil.example".into());
        assert!(!request.is_from_our_page());
    }

    #[test]
    fn gzip_shrinks_large_json_responses_when_accepted() {
        let big = json!({ "messages": (0..40).map(|i| format!("hello world repeated message {i}")).collect::<Vec<_>>() });
        let raw_len = serde_json::to_vec(&big).unwrap().len();
        let (uncompressed, flag0) = Reply::json(200, &big).maybe_gzip("");
        assert!(!flag0);
        assert_eq!(uncompressed.body.len(), raw_len);
        let (compressed, flag1) = Reply::json(200, &big).maybe_gzip("br, gzip, deflate");
        assert!(flag1);
        assert!(
            compressed.body.len() * 3 < raw_len,
            "expected >66% gzip savings"
        );
        let mut dec = flate2::read::GzDecoder::new(compressed.body.as_slice());
        let mut out = Vec::new();
        std::io::Read::read_to_end(&mut dec, &mut out).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&out).unwrap(), big);
    }
}
