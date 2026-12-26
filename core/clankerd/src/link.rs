//! `clankerd link`: joins standard input and output to this machine's hub.
//!
//! Another computer runs it over SSH. SSH decides who may connect; the hub's bearer token is read and
//! used here, so it never leaves the machine. The first line written is a [`LinkHello`]; after that both
//! directions carry the ordinary NDJSON frames of the daemon, plus pings that notice a dead connection.

use std::io::{self, BufRead, BufReader, Write};
use std::process::ExitCode;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use clanker_protocol::{Envelope, PROTOCOL_VERSION};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::auth::AUTH_SCHEME;
use crate::frames::METHOD_DRAIN;
use crate::hub::lock;
use crate::hub_home::HubHome;
use crate::state::{compute_current_exe_sha256, SharedDaemonState};
use crate::transport::Conn;
use crate::AUTH_METHOD;

/// Bump when a computer on the old version can no longer use the new one.
pub const LINK_VERSION: u32 = 1;
pub const PING_LINE: &[u8] = b"{\"clankerPing\":1}\n";
pub const PONG_LINE: &[u8] = b"{\"clankerPong\":1}\n";
pub const HELLO_PREFIX: &str = "{\"clankerLink\":";
pub const PING_EVERY: Duration = Duration::from_secs(10);
/// Without a sign of life for this long, the other side is gone (closed laptop, lost network).
pub const SILENCE_LIMIT: Duration = Duration::from_secs(40);
const START_TIMEOUT: Duration = Duration::from_secs(12);
const START_AGAIN: Duration = Duration::from_secs(3);
const MAX_BACKLOG: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkHello {
    pub clanker_link: u32,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub welcome: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn is_ping(line: &[u8]) -> bool {
    line.starts_with(b"{\"clankerPing\"")
}

pub fn is_pong(line: &[u8]) -> bool {
    line.starts_with(b"{\"clankerPong\"")
}

/// Above the limit of a frame (16 MiB), so that a longer one is refused where it says why.
const MAX_RAW_LINE: u64 = 32 * 1024 * 1024;

/// Reads one line including its newline. `None` at the end of the stream.
pub fn read_raw_line(reader: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    let mut line = Vec::new();
    if io::Read::take(&mut *reader, MAX_RAW_LINE).read_until(b'\n', &mut line)? == 0 {
        return Ok(None);
    }
    if line.len() as u64 == MAX_RAW_LINE && !line.ends_with(b"\n") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the other side sent a line without an end",
        ));
    }
    Ok(Some(line))
}

/// An authenticated connection to a daemon on this machine.
pub fn connect(state: &SharedDaemonState) -> Result<(BufReader<Conn>, Conn, Value), String> {
    let mut conn = Conn::connect(&state.endpoint).map_err(|e| format!("cannot connect: {e}"))?;
    let frame = Envelope::req(
        "link-auth",
        None,
        None,
        AUTH_METHOD,
        json!({ "scheme": AUTH_SCHEME, "token": state.token }),
    );
    let mut bytes = serde_json::to_vec(&frame).map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    conn.write_all(&bytes)
        .map_err(|e| format!("cannot sign in to the hub: {e}"))?;
    let mut reader = BufReader::new(conn.try_clone().map_err(|e| e.to_string())?);
    let line = read_raw_line(&mut reader)
        .map_err(|e| e.to_string())?
        .ok_or("the hub closed the connection")?;
    match serde_json::from_slice::<Envelope>(&line) {
        Ok(Envelope::Res {
            ok: true, result, ..
        }) => Ok((reader, conn, result.unwrap_or_else(|| json!({})))),
        Ok(Envelope::Res { error, .. }) => Err(error.map_or_else(
            || "the hub refused the connection".to_owned(),
            |e| e.message,
        )),
        _ => Err("the hub sent an unexpected answer".to_owned()),
    }
}

fn send_drain(conn: &mut Conn, params: Value) -> io::Result<()> {
    let frame = Envelope::req("link-drain", None, None, METHOD_DRAIN, params);
    let mut bytes = serde_json::to_vec(&frame)?;
    bytes.push(b'\n');
    conn.write_all(&bytes)
}

/// Asks the hub to stop. It takes no new turns and ends when the running ones are finished.
pub fn drain(home: &HubHome) -> Result<(), String> {
    let state = home.read_state().ok_or("no hub is running")?;
    let (mut reader, mut conn, _) = connect(&state)?;
    send_drain(&mut conn, json!({})).map_err(|e| e.to_string())?;
    read_raw_line(&mut reader).map_err(|e| e.to_string())?;
    Ok(())
}

/// Asks a running hub something. A monitor needs an answer also when the hub hangs, so it can set a limit.
pub fn ask(
    home: &HubHome,
    method: &str,
    params: Value,
    limit: Option<Duration>,
) -> Result<Value, String> {
    let Some(limit) = limit else {
        return ask_and_wait(home, method, params);
    };
    let (tx, rx) = mpsc::channel();
    let (home, method) = (home.clone(), method.to_owned());
    thread::spawn(move || {
        let _ = tx.send(ask_and_wait(&home, &method, params));
    });
    rx.recv_timeout(limit)
        .unwrap_or_else(|_| Err("the hub does not answer; it may hang".to_owned()))
}

fn ask_and_wait(home: &HubHome, method: &str, params: Value) -> Result<Value, String> {
    let state = home.read_state().ok_or("no hub is running")?;
    let (mut reader, mut conn, _) = connect(&state)?;
    let mut bytes = serde_json::to_vec(&Envelope::req("ask", None, None, method, params))
        .map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    conn.write_all(&bytes).map_err(|e| e.to_string())?;
    loop {
        let line = read_raw_line(&mut reader)
            .map_err(|e| e.to_string())?
            .ok_or("the hub closed the connection")?;
        if let Ok(Envelope::Res {
            id, result, error, ..
        }) = serde_json::from_slice(&line)
        {
            if id == "ask" {
                return error.map_or_else(|| Ok(result.unwrap_or_default()), |e| Err(e.message));
            }
        }
    }
}

/// Connects to the hub, starting it when needed, and replacing an idle one of another version.
pub fn connect_or_start(home: &HubHome) -> Result<(BufReader<Conn>, Conn, Value), String> {
    if let Some(state) = home.read_state() {
        if let Ok((reader, mut conn, welcome)) = connect(&state) {
            let mine = compute_current_exe_sha256();
            let same = welcome.get("binarySha256").and_then(Value::as_str) == mine.as_deref();
            let busy = welcome
                .get("activeSessions")
                .and_then(Value::as_u64)
                .unwrap_or(0)
                > 0;
            // Only the last client may replace the hub: others would lose their connection.
            let others = welcome.get("clients").and_then(Value::as_u64).unwrap_or(1) > 0;
            let ending = welcome.get("draining") == Some(&json!(true));
            if !same && !ending && (busy || others) {
                // It makes room for the new version as soon as nothing runs, however long that takes.
                let exe = std::env::current_exe().unwrap_or_default();
                let _ = send_drain(
                    &mut conn,
                    json!({ "whenIdle": true, "exe": exe.to_string_lossy() }),
                );
                let mut reader = reader;
                read_raw_line(&mut reader).map_err(|e| e.to_string())?;
                return Ok((reader, conn, welcome));
            }
            if busy || (!ending && same) {
                return Ok((reader, conn, welcome));
            }
            if !ending {
                let _ = send_drain(&mut conn, json!({}));
            }
        }
    }
    // One that is just ending still holds the address, and a new one would give up. It gets time to go.
    let endpoint = home.endpoint().map_err(|e| e.to_string())?;
    let deadline = Instant::now() + START_TIMEOUT;
    while answers(&endpoint) && Instant::now() < deadline {
        // Somebody else may have started the new one in the meantime.
        if let Some(Ok((reader, conn, welcome))) = home.read_state().as_ref().map(connect) {
            if welcome.get("draining") != Some(&json!(true)) {
                return Ok((reader, conn, welcome));
            }
        }
        thread::sleep(Duration::from_millis(50));
    }
    if answers(&endpoint) {
        return Err(
            "the hub was stopped and is still finishing a reply; try again when it is done".into(),
        );
    }
    home.spawn_detached()
        .map_err(|e| format!("cannot start the hub: {e}"))?;
    // After a power cut the state file still has the key of the hub before, at the same address. The new
    // one replaces it a moment after it begins to listen.
    let deadline = Instant::now() + START_TIMEOUT;
    let mut again = Instant::now() + START_AGAIN;
    loop {
        if let Some(Ok(connected)) = home.read_state().as_ref().map(connect) {
            return Ok(connected);
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "the hub did not start; see {}",
                home.log_file().to_string_lossy()
            ));
        }
        if Instant::now() >= again {
            // To the system a service that is just ending still runs, so starting it changed nothing. A hub too many
            // finds the address taken and goes.
            again = Instant::now() + START_AGAIN;
            if !answers(&endpoint) {
                let _ = home.spawn_detached();
            }
        }
        thread::sleep(Duration::from_millis(40));
    }
}

fn answers(endpoint: &str) -> bool {
    Conn::connect(endpoint).map(|c| c.shutdown()).is_ok()
}

fn write_stdout(out: &Mutex<io::Stdout>, bytes: &[u8]) -> bool {
    let mut out = lock(out);
    out.write_all(bytes).and_then(|()| out.flush()).is_ok()
}

pub fn run(home: &HubHome) -> ExitCode {
    let out = Arc::new(Mutex::new(io::stdout()));
    let hello = |hello: &LinkHello| {
        let mut bytes = serde_json::to_vec(hello).unwrap_or_default();
        bytes.push(b'\n');
        write_stdout(&out, &bytes)
    };
    let (mut reader, mut conn, mut welcome) = match connect_or_start(home) {
        Ok(parts) => parts,
        Err(error) => {
            hello(&LinkHello {
                clanker_link: LINK_VERSION,
                ok: false,
                welcome: None,
                error: Some(error),
            });
            return ExitCode::from(3);
        }
    };
    if let Some(map) = welcome.as_object_mut() {
        map.insert("linkVersion".into(), json!(LINK_VERSION));
        map.entry("protocolVersion")
            .or_insert(json!(PROTOCOL_VERSION));
    }
    if !hello(&LinkHello {
        clanker_link: LINK_VERSION,
        ok: true,
        welcome: Some(welcome),
        error: None,
    }) {
        return ExitCode::FAILURE;
    }

    // The daemon drops a client that stops reading. Take its frames at once and let them wait here
    // while a slow network catches up.
    let backlog = Arc::new(AtomicUsize::new(0));
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    let writer = {
        let (out, backlog) = (Arc::clone(&out), Arc::clone(&backlog));
        thread::spawn(move || {
            for line in rx {
                backlog.fetch_sub(line.len(), Ordering::SeqCst);
                if !write_stdout(&out, &line) {
                    std::process::exit(0);
                }
            }
        })
    };
    let from_hub = {
        let conn = conn.try_clone();
        let backlog = Arc::clone(&backlog);
        let tx = tx.clone();
        thread::spawn(move || {
            while let Ok(Some(line)) = read_raw_line(&mut reader) {
                if backlog.fetch_add(line.len(), Ordering::SeqCst) > MAX_BACKLOG
                    || tx.send(line).is_err()
                {
                    break;
                }
            }
            if let Ok(conn) = conn {
                conn.shutdown();
            }
        })
    };

    let last_seen = Arc::new(Mutex::new(Instant::now()));
    {
        let last_seen = Arc::clone(&last_seen);
        let conn = conn.try_clone();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(2));
            if lock(&last_seen).elapsed() > SILENCE_LIMIT {
                if let Ok(conn) = &conn {
                    conn.shutdown();
                }
                std::process::exit(0);
            }
        });
    }
    {
        let last_seen = Arc::clone(&last_seen);
        let backlog = Arc::clone(&backlog);
        thread::spawn(move || {
            let mut stdin = BufReader::new(io::stdin());
            while let Ok(Some(line)) = read_raw_line(&mut stdin) {
                *lock(&last_seen) = Instant::now();
                if is_ping(&line) {
                    backlog.fetch_add(PONG_LINE.len(), Ordering::SeqCst);
                    if tx.send(PONG_LINE.to_vec()).is_err() {
                        break;
                    }
                } else if conn.write_all(&line).is_err() {
                    break;
                }
            }
            conn.shutdown();
        });
    }
    let _ = from_hub.join();
    // Let the last frames out, but never hang on a reader that is gone.
    let deadline = Instant::now() + Duration::from_secs(5);
    while backlog.load(Ordering::SeqCst) > 0 && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(5));
    }
    drop(writer);
    let _ = lock(&out).flush();
    ExitCode::SUCCESS
}
