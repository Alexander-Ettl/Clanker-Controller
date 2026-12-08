//! Bridge between authenticated clients and the single shared multiplexer.
//!
//! - Client frames are funnelled into one [`ChannelReader`] the multiplexer reads.
//! - Multiplexer output is split into lines by [`RouterWriter`] and broadcast to
//!   every authenticated client through bounded per-client queues (a client
//!   that cannot keep up is disconnected instead of stalling the multiplexer).
//!   Command ids are namespaced per client so each `res` reaches only the
//!   client that sent the `cmd`.
//! - The idle timer injects `active_pids` probes and swallows their answers so a
//!   detached daemon with running child CLIs is never considered idle.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::sync::mpsc::{Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use clanker_protocol::{Envelope, NdjsonFramer};
use serde_json::Value;

use crate::transport::Conn;

/// Frames queued per client before it is considered too slow and dropped.
pub const CLIENT_QUEUE_FRAMES: usize = 4096;
pub const PROBE_ID_PREFIX: &str = "clankerd:probe:";
/// Prefix of client-namespaced command ids inside the daemon.
pub const CLIENT_TAG_PREFIX: &str = "clankerd-c";
const PROBE_INTERVAL: Duration = Duration::from_millis(250);
const PROBE_FRESHNESS: Duration = Duration::from_secs(1);

pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Input for the multiplexer's host stream.
pub enum MuxInput {
    Data(Vec<u8>),
    Eof,
}

/// `Read` adapter over a channel; returns EOF on [`MuxInput::Eof`] or when all senders drop.
pub struct ChannelReader {
    rx: Receiver<MuxInput>,
    buf: Vec<u8>,
    pos: usize,
    eof: bool,
}

impl ChannelReader {
    pub fn new(rx: Receiver<MuxInput>) -> Self {
        Self {
            rx,
            buf: Vec::new(),
            pos: 0,
            eof: false,
        }
    }
}

impl Read for ChannelReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        while !self.eof && self.pos >= self.buf.len() {
            match self.rx.recv() {
                Ok(MuxInput::Data(data)) => {
                    self.buf = data;
                    self.pos = 0;
                }
                Ok(MuxInput::Eof) | Err(_) => self.eof = true,
            }
        }
        if self.eof && self.pos >= self.buf.len() {
            return Ok(0);
        }
        let n = out.len().min(self.buf.len() - self.pos);
        out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

/// `Write` adapter handed to the multiplexer; routes each complete NDJSON line.
pub struct RouterWriter {
    hub: Arc<Hub>,
    framer: NdjsonFramer,
}

impl RouterWriter {
    pub fn new(hub: Arc<Hub>) -> Self {
        Self {
            hub,
            framer: NdjsonFramer::default(),
        }
    }
}

impl Write for RouterWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        for line in self.framer.push(buf).into_iter().flatten() {
            self.hub.route_outbound(line);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

struct ClientSlot {
    tx: SyncSender<Vec<u8>>,
    conn: Conn,
}

/// Queues `frame` for a client; returns `false` if the client must be dropped.
fn deliver(slot: &ClientSlot, frame: Vec<u8>) -> bool {
    match slot.tx.try_send(frame) {
        Ok(()) => true,
        Err(TrySendError::Full(_)) => {
            eprintln!("clankerd: dropping client that stopped reading");
            slot.conn.shutdown();
            false
        }
        Err(TrySendError::Disconnected(_)) => false,
    }
}

/// Splits `clankerd-c<client>:<original>` into its parts.
fn untag(id: &str) -> Option<(u64, &str)> {
    let rest = id.strip_prefix(CLIENT_TAG_PREFIX)?;
    let (client, original) = rest.split_once(':')?;
    Some((client.parse().ok()?, original))
}

struct HubState {
    clients: HashMap<u64, ClientSlot>,
    next_client: u64,
    /// Start of the current no-clients / no-children period.
    idle_since: Instant,
    probe_seq: u64,
    probe_sent: Option<Instant>,
    /// When the last probe answer arrived and how many child PIDs it listed.
    probe_answer: Option<(Instant, usize)>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum IdlePoll {
    Busy,
    /// Send this NDJSON line (with trailing `\n`) to the multiplexer.
    Probe(Vec<u8>),
    Idle,
}

pub struct Hub {
    state: Mutex<HubState>,
}

impl Default for Hub {
    fn default() -> Self {
        Self::new()
    }
}

impl Hub {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(HubState {
                clients: HashMap::new(),
                next_client: 1,
                idle_since: Instant::now(),
                probe_seq: 0,
                probe_sent: None,
                probe_answer: None,
            }),
        }
    }

    /// Adds an authenticated client that should receive multiplexer output.
    pub fn register(&self, tx: SyncSender<Vec<u8>>, conn: Conn) -> u64 {
        let mut st = lock(&self.state);
        let id = st.next_client;
        st.next_client += 1;
        st.clients.insert(id, ClientSlot { tx, conn });
        st.idle_since = Instant::now();
        id
    }

    pub fn unregister(&self, id: u64) {
        let mut st = lock(&self.state);
        st.clients.remove(&id);
        st.idle_since = Instant::now();
    }

    pub fn client_count(&self) -> usize {
        lock(&self.state).clients.len()
    }

    /// Records client activity (resets the idle timer).
    pub fn touch(&self) {
        lock(&self.state).idle_since = Instant::now();
    }

    /// Drops every client queue so writer threads flush what is queued and close.
    pub fn close_all(&self) {
        lock(&self.state).clients.clear();
    }

    /// Rewrites a client `cmd` line so its `id` is namespaced by `client`
    /// (`clankerd-c<client>:<id>`); the matching `res` is routed back to that
    /// client only, with the original id restored. Lines without an id pass through.
    pub fn tag_command(client: u64, line: String) -> Vec<u8> {
        let mut bytes = match serde_json::from_str::<Value>(&line) {
            Ok(mut value) => match value.get("id").and_then(Value::as_str) {
                Some(id) => {
                    let tagged = format!("{CLIENT_TAG_PREFIX}{client}:{id}");
                    value["id"] = Value::String(tagged);
                    serde_json::to_vec(&value).unwrap_or_else(|_| line.into_bytes())
                }
                None => line.into_bytes(),
            },
            Err(_) => line.into_bytes(),
        };
        bytes.push(b'\n');
        bytes
    }

    /// Routes one line written by the multiplexer: probe answers are consumed,
    /// tagged `res` frames go back to their client, everything else is broadcast.
    pub fn route_outbound(&self, line: String) {
        if line.contains(r#""kind":"res""#) {
            if let Ok(Envelope::Res {
                id,
                ok,
                result,
                error,
                ..
            }) = serde_json::from_str(&line)
            {
                if id.starts_with(PROBE_ID_PREFIX) {
                    let pids = result
                        .as_ref()
                        .and_then(|r| r.get("pids"))
                        .and_then(Value::as_array)
                        .map_or(0, Vec::len);
                    self.record_probe_answer(ok, pids);
                    return;
                }
                if let Some((client, original)) = untag(&id) {
                    let env = Envelope::Res {
                        v: clanker_protocol::PROTOCOL_VERSION,
                        id: original.to_owned(),
                        ok,
                        result,
                        error,
                    };
                    if let Ok(mut frame) = serde_json::to_vec(&env) {
                        frame.push(b'\n');
                        self.send_to(client, frame);
                    }
                    return;
                }
            }
        }
        let mut frame = line.into_bytes();
        frame.push(b'\n');
        self.broadcast(frame);
    }

    fn send_to(&self, client: u64, frame: Vec<u8>) {
        let mut st = lock(&self.state);
        if let Some(slot) = st.clients.get(&client) {
            if !deliver(slot, frame) {
                st.clients.remove(&client);
            }
        }
    }

    fn broadcast(&self, frame: Vec<u8>) {
        let mut st = lock(&self.state);
        st.clients.retain(|_, slot| deliver(slot, frame.clone()));
    }

    fn record_probe_answer(&self, ok: bool, pids: usize) {
        let mut st = lock(&self.state);
        let now = Instant::now();
        // A failed probe is treated as "busy" so we never shut down on an error.
        let busy = if ok { pids } else { usize::MAX };
        st.probe_answer = Some((now, busy));
        if busy > 0 {
            st.idle_since = now;
        }
    }

    /// Advances the idle state machine. Idle means: no authenticated client and
    /// a fresh `active_pids` answer reporting no children, continuously for `timeout`.
    pub fn idle_poll(&self, now: Instant, timeout: Duration) -> IdlePoll {
        let mut st = lock(&self.state);
        if !st.clients.is_empty() {
            st.idle_since = now;
            return IdlePoll::Busy;
        }
        let idle_for = now.saturating_duration_since(st.idle_since);
        let fresh_zero = matches!(
            st.probe_answer,
            Some((at, 0)) if at >= st.idle_since && now.saturating_duration_since(at) <= PROBE_FRESHNESS
        );
        if idle_for >= timeout && fresh_zero {
            return IdlePoll::Idle;
        }
        if st
            .probe_sent
            .is_none_or(|t| now.saturating_duration_since(t) >= PROBE_INTERVAL)
        {
            st.probe_seq += 1;
            st.probe_sent = Some(now);
            let frame = format!(
                r#"{{"v":1,"kind":"cmd","id":"{PROBE_ID_PREFIX}{}","command":{{"type":"active_pids"}}}}"#,
                st.probe_seq
            );
            let mut bytes = frame.into_bytes();
            bytes.push(b'\n');
            return IdlePoll::Probe(bytes);
        }
        IdlePoll::Busy
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn channel_reader_streams_chunks_then_eof() {
        let (tx, rx) = mpsc::channel();
        tx.send(MuxInput::Data(b"abc".to_vec())).unwrap();
        tx.send(MuxInput::Data(b"de\n".to_vec())).unwrap();
        tx.send(MuxInput::Eof).unwrap();
        tx.send(MuxInput::Data(b"ignored".to_vec())).unwrap();
        let mut out = String::new();
        ChannelReader::new(rx).read_to_string(&mut out).unwrap();
        assert_eq!(out, "abcde\n");
    }

    #[test]
    fn probe_frames_are_valid_commands_and_answers_are_swallowed() {
        let hub = Hub::new();
        let start = Instant::now();
        let IdlePoll::Probe(frame) = hub.idle_poll(start, Duration::from_millis(100)) else {
            panic!("expected a probe");
        };
        let env: Envelope = serde_json::from_slice(&frame).unwrap();
        assert!(matches!(env, Envelope::Cmd { id: Some(ref id), .. } if id == "clankerd:probe:1"));
        // No probe answer yet: never idle, and no second probe before the interval.
        assert_eq!(
            hub.idle_poll(start + Duration::from_millis(10), Duration::ZERO),
            IdlePoll::Busy
        );

        hub.route_outbound(
            r#"{"v":1,"kind":"res","id":"clankerd:probe:1","ok":true,"result":{"pids":[42]}}"#
                .into(),
        );
        assert_ne!(
            hub.idle_poll(Instant::now(), Duration::ZERO),
            IdlePoll::Idle
        );

        hub.route_outbound(
            r#"{"v":1,"kind":"res","id":"clankerd:probe:2","ok":true,"result":{"pids":[]}}"#.into(),
        );
        assert_eq!(
            hub.idle_poll(Instant::now(), Duration::ZERO),
            IdlePoll::Idle
        );
    }

    #[test]
    fn command_ids_round_trip_to_their_client_only() {
        let tagged = Hub::tag_command(
            7,
            r#"{"v":1,"kind":"cmd","id":"q1","command":{"type":"active_pids"}}"#.into(),
        );
        let value: Value = serde_json::from_slice(&tagged).unwrap();
        assert_eq!(value["id"], "clankerd-c7:q1");
        assert_eq!(untag("clankerd-c7:q1"), Some((7, "q1")));
        assert_eq!(
            untag("clankerd-c7:clankerd-c2:x"),
            Some((7, "clankerd-c2:x"))
        );
        assert_eq!(untag("q1"), None);
        assert_eq!(untag("clankerd-cX:q1"), None);
        // No id: passed through untouched.
        let raw = r#"{"v":1,"kind":"cmd","chatId":"c","command":{"type":"dispose_chat"}}"#;
        assert_eq!(
            Hub::tag_command(1, raw.into()),
            format!("{raw}\n").into_bytes()
        );
    }

    #[test]
    fn idle_requires_the_full_timeout() {
        let hub = Hub::new();
        hub.route_outbound(
            r#"{"v":1,"kind":"res","id":"clankerd:probe:9","ok":true,"result":{"pids":[]}}"#.into(),
        );
        assert_ne!(
            hub.idle_poll(Instant::now(), Duration::from_secs(60)),
            IdlePoll::Idle
        );
    }

    #[test]
    fn failed_probe_counts_as_busy() {
        let hub = Hub::new();
        hub.route_outbound(r#"{"v":1,"kind":"res","id":"clankerd:probe:1","ok":false,"error":{"code":"X","message":"m"}}"#.into());
        assert_ne!(
            hub.idle_poll(Instant::now(), Duration::ZERO),
            IdlePoll::Idle
        );
    }
}
