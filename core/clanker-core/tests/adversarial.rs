//! Independent adversarial verification suite for `clanker-core` v0.4.0.
//!
//! Covers:
//! 1. Split multi-byte UTF-8 sequences (2-, 3-, 4-byte) across 1-byte/2-byte/prime chunks
//!    through `NdjsonFramer`, `NdjsonReader`, and `Multiplexer::run_streams` (including real OS pipes).
//! 2. Oversized NDJSON lines (exact 16 MiB valid + `> 16 MiB` recovery on next valid line)
//!    and CRLF (`\r\n`) handling in framing and live multiplexer pipes.
//! 3. Interleaved high-volume stderr bursts during active stdout streaming.
//! 4. Double `Stop` (`stop_turn` interrupt x2) and rapid cancel-then-send races.
//! 5. Late `respond_approval` / `respond_question` commands after interrupt, completion, or invalid chat.
//! 8. ACP readiness: multiplexer neutrality, custom mock ACP `ProviderDriver` end-to-end via
//!    `DriverRegistry` + `Multiplexer::run_streams`, `JsonRpcPeer` bidirectional/out-of-order RPC,
//!    and lossless round-trip of unknown forward-compatible optional event fields.

#![cfg_attr(not(unix), allow(dead_code, unused_imports))]

use std::collections::{BTreeMap, VecDeque};
use std::io::{self, BufReader, Cursor, Read, Write};
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use clanker_core::{
    DriverAction, DriverError, DriverFinish, DriverRegistry, DriverTurnRequest, Multiplexer,
    ProviderDriver,
};
use clanker_protocol::events::{
    ApprovalOption, ApprovalOptionKind, ApprovalRequiredPayload, AvailableCommand, ModeInfo,
    PlanEntry, PlanPriority, PlanStatus, ToolKind, ToolLocation, ToolStartPayload, ToolStatus,
    TurnCompletePayload,
};
use clanker_protocol::{
    AnswerValue, Command, Envelope, FramingError, IncomingRpc, JsonRpcId, JsonRpcMessage,
    JsonRpcPeer, NdjsonFramer, NdjsonReader, NdjsonWriter, PermissionMode, RespondApprovalCommand,
    StartTurnCommand, StopMode, StopReason, StreamEvent, WireDialect, MAX_FRAME_BYTES,
};
use clanker_stream::SpawnSpec;
use serde_json::{json, Value};

// ---------------------------------------------------------------------------
// Shared test helpers (in-memory interactive streams, slow chunk reader, temp dirs)
// ---------------------------------------------------------------------------

struct SlowChunkReader {
    data: Vec<u8>,
    pos: usize,
    chunk_size: usize,
}

impl SlowChunkReader {
    fn new(data: Vec<u8>, chunk_size: usize) -> Self {
        Self {
            data,
            pos: 0,
            chunk_size: chunk_size.max(1),
        }
    }
}

impl Read for SlowChunkReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.data.len() {
            return Ok(0);
        }
        let n = (self.data.len() - self.pos)
            .min(self.chunk_size)
            .min(buf.len());
        buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

struct ChannelReader {
    rx: Receiver<Vec<u8>>,
    buf: VecDeque<u8>,
}

impl ChannelReader {
    fn new(rx: Receiver<Vec<u8>>) -> Self {
        Self {
            rx,
            buf: VecDeque::new(),
        }
    }
}

impl Read for ChannelReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.buf.is_empty() {
            match self.rx.recv() {
                Ok(bytes) if !bytes.is_empty() => self.buf.extend(bytes),
                Ok(_) => return Ok(0),
                Err(_) => return Ok(0),
            }
        }
        let mut count = 0;
        while count < out.len() {
            if let Some(b) = self.buf.pop_front() {
                out[count] = b;
                count += 1;
            } else {
                break;
            }
        }
        Ok(count)
    }
}

struct LineChannelWriter {
    tx: Sender<String>,
    framer: NdjsonFramer,
}

impl LineChannelWriter {
    fn new(tx: Sender<String>) -> Self {
        Self {
            tx,
            framer: NdjsonFramer::new(MAX_FRAME_BYTES),
        }
    }
}

impl Write for LineChannelWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        for line in self.framer.push(buf).into_iter().flatten() {
            let _ = self.tx.send(line);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

struct InteractiveMux {
    in_tx: Option<Sender<Vec<u8>>>,
    out_rx: Receiver<String>,
    handle: Option<thread::JoinHandle<()>>,
}

impl InteractiveMux {
    fn start(drivers: DriverRegistry) -> Self {
        let (in_tx, in_rx) = mpsc::channel::<Vec<u8>>();
        let (out_tx, out_rx) = mpsc::channel::<String>();
        let reader = ChannelReader::new(in_rx);
        let writer = LineChannelWriter::new(out_tx);
        let handle = thread::spawn(move || {
            let _ = Multiplexer::run_streams(drivers, reader, writer);
        });
        Self {
            in_tx: Some(in_tx),
            out_rx,
            handle: Some(handle),
        }
    }

    fn send_raw(&self, bytes: Vec<u8>) {
        if let Some(tx) = &self.in_tx {
            tx.send(bytes).expect("send raw bytes to multiplexer");
        }
    }

    fn send_envelope(&self, env: &Envelope) {
        let mut line = serde_json::to_vec(env).expect("serialize envelope");
        line.push(b'\n');
        self.send_raw(line);
    }

    fn send_envelope_crlf(&self, env: &Envelope) {
        let mut line = serde_json::to_vec(env).expect("serialize envelope");
        line.extend_from_slice(b"\r\n");
        self.send_raw(line);
    }

    fn recv_envelope(&self, timeout: Duration) -> Option<Envelope> {
        let line = self.out_rx.recv_timeout(timeout).ok()?;
        Some(serde_json::from_str(&line).expect("multiplexer emitted valid Envelope JSON"))
    }

    fn recv_until<F>(&self, timeout: Duration, mut pred: F) -> Vec<Envelope>
    where
        F: FnMut(&Envelope) -> bool,
    {
        let deadline = Instant::now() + timeout;
        let mut seen = Vec::new();
        while Instant::now() < deadline {
            let rem = deadline.saturating_duration_since(Instant::now());
            match self
                .out_rx
                .recv_timeout(rem.min(Duration::from_millis(200)))
            {
                Ok(line) => {
                    let env: Envelope =
                        serde_json::from_str(&line).expect("multiplexer emitted valid Envelope");
                    let done = pred(&env);
                    seen.push(env);
                    if done {
                        return seen;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        seen
    }

    fn shutdown_and_join(mut self) {
        self.send_envelope(&Envelope::cmd(
            Some("shutdown-final".to_owned()),
            None,
            None,
            Command::Shutdown {
                reason: Some("test_done".to_owned()),
            },
        ));
        self.in_tx.take();
        if let Some(h) = self.handle.take() {
            h.join().expect("multiplexer thread exited cleanly");
        }
    }
}

fn make_temp_dir(prefix: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn minimal_start_cmd(
    agent: &str,
    prompt: &str,
    cwd: &str,
    bin: Option<String>,
) -> StartTurnCommand {
    StartTurnCommand {
        agent: agent.to_owned(),
        prompt: prompt.to_owned(),
        cwd: cwd.to_owned(),
        attachments: Vec::new(),
        attachments_dir: None,
        knowledge_dirs: Vec::new(),
        model: None,
        effort: None,
        resume: None,
        fresh_prompt: None,
        permission_mode: Some(PermissionMode::FullAccess),
        interactive: Some(false),
        plan_mode: Some(false),
        session_name: None,
        compact: Some(false),
        auto_compact: Some(false),
        keep_agy_warm: Some(false),
        agy_idle_ms: None,
        codex_idle_ms: None,
        prompt_reactions: Some(false),
        codex_command: None,
        codex_command_args: Vec::new(),
        acp_command: None,
        acp_command_args: Vec::new(),
        acp_client_capabilities: None,
        attempt: Some(0),
        account_id: None,
        env: BTreeMap::new(),
        binary_path: bin,
        agy_home: None,
        session_dir: None,
        workspace_roots: None,
    }
}

#[cfg(unix)]
fn write_executable_script(dir: &std::path::Path, name: &str, body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join(name);
    std::fs::write(&path, body).expect("write script");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("chmod +x");
    path
}

// ===========================================================================
// 1. Split multi-byte UTF-8 sequences (2-, 3-, and 4-byte) across chunk boundaries
// ===========================================================================

#[test]
fn adversarial_1_split_multibyte_utf8_framer_reader_and_multiplexer() {
    let payload = "Umlauts: äöüÄÖÜß | CJK: 日本語中文한국어€✓ | Emoji: 🚀🔥👨‍👩‍👧‍👦🎉";
    let frame1 = Envelope::event(
        "chat-utf8",
        Some("turn-1".to_owned()),
        StreamEvent::Delta {
            text: payload.to_owned(),
            model: None,
            agent: Some("claude".to_owned()),
            agy_quota_error: None,
            extra: BTreeMap::new(),
        },
    );
    let frame2 = Envelope::event(
        "chat-utf8",
        Some("turn-1".to_owned()),
        StreamEvent::Thought {
            text: "Überprüfung 日本語 🧪✅".to_owned(),
            agent: Some("claude".to_owned()),
            extra: BTreeMap::new(),
        },
    );

    let line1 = serde_json::to_string(&frame1).unwrap();
    let line2 = serde_json::to_string(&frame2).unwrap();
    let mut wire = Vec::new();
    wire.extend_from_slice(line1.as_bytes());
    wire.extend_from_slice(b"\r\n");
    wire.extend_from_slice(line2.as_bytes());
    wire.push(b'\n');

    // A. Test NdjsonFramer across 1-byte, 2-byte, 3-byte, 5-byte, and 7-byte splits.
    for chunk_size in [1usize, 2, 3, 5, 7] {
        let mut framer = NdjsonFramer::default();
        let mut lines = Vec::new();
        for chunk in wire.chunks(chunk_size) {
            for res in framer.push(chunk) {
                lines.push(res.expect("split UTF-8 must decode cleanly"));
            }
        }
        assert!(framer.finish().is_none());
        assert_eq!(lines.len(), 2, "chunk_size={chunk_size}");
        assert_eq!(lines[0], line1, "chunk_size={chunk_size} line1 mismatch");
        assert_eq!(lines[1], line2, "chunk_size={chunk_size} line2 mismatch");
    }

    // B. Test NdjsonReader over a 1-byte-at-a-time Read implementation.
    let mut reader = NdjsonReader::new(BufReader::with_capacity(
        3,
        SlowChunkReader::new(wire.clone(), 1),
    ));
    let decoded1: Envelope = reader
        .read_frame()
        .expect("read frame 1")
        .expect("frame 1 present");
    let decoded2: Envelope = reader
        .read_frame()
        .expect("read frame 2")
        .expect("frame 2 present");
    assert!(reader.read_frame::<Envelope>().unwrap().is_none());
    assert_eq!(decoded1, frame1);
    assert_eq!(decoded2, frame2);

    // C. Test Multiplexer::run_streams with 1-byte-split host commands AND a real child pipe
    //    emitting 2-, 3-, and 4-byte UTF-8 split across individual OS pipe writes.
    #[cfg(unix)]
    {
        let tmp = make_temp_dir("adv-utf8-mux");
        // Write a child script using node (guaranteed in test env) or sh printf to emit raw split UTF-8 bytes.
        let child_script = write_executable_script(
            &tmp,
            "split-utf8-claude.sh",
            r#"#!/bin/sh
cat >/dev/null
node -e '
const fs = require("node:fs");
fs.writeSync(1, JSON.stringify({ type: "system", subtype: "init", session_id: "sess-utf8" }) + "\n");
const text = "äöüÄÖÜß 日本語中文한국어€✓ 🚀🔥👨‍👩‍👧‍👦🎉";
const lineBuf = Buffer.from(
  JSON.stringify({
    type: "assistant",
    message: { id: "m1", content: [{ type: "text", text }] },
  }) + "\r\n",
  "utf8"
);
// Write literally 1 byte at a time across OS write() syscalls with brief yields so multi-byte
// UTF-8 codepoints and CRLF are split across real pipe read() boundaries.
let i = 0;
function pump() {
  if (i >= lineBuf.length) {
    fs.writeSync(1, JSON.stringify({ type: "result", session_id: "sess-utf8" }) + "\r\n");
    return;
  }
  fs.writeSync(1, lineBuf.subarray(i, i + 1));
  i += 1;
  if (i % 7 === 0) setTimeout(pump, 1);
  else setImmediate(pump);
}
pump();
'
"#,
        );

        let start_cmd = Envelope::cmd(
            Some("c1".to_owned()),
            Some("chat-utf8-pipe".to_owned()),
            Some("turn-utf8".to_owned()),
            Command::StartTurn(Box::new(minimal_start_cmd(
                "claude",
                payload,
                &tmp.to_string_lossy(),
                Some(child_script.to_string_lossy().into_owned()),
            ))),
        );

        let mux = InteractiveMux::start(DriverRegistry::default_v04());
        // Feed the start_turn command to the multiplexer 1 byte at a time!
        let mut cmd_bytes = serde_json::to_vec(&start_cmd).unwrap();
        cmd_bytes.extend_from_slice(b"\r\n");
        for b in cmd_bytes {
            mux.send_raw(vec![b]);
        }

        let frames = mux.recv_until(Duration::from_secs(6), |env| {
            matches!(
                env,
                Envelope::Event {
                    event: StreamEvent::TurnComplete(_),
                    ..
                }
            )
        });

        let deltas: Vec<String> = frames
            .iter()
            .filter_map(|f| match f {
                Envelope::Event {
                    event: StreamEvent::Delta { text, .. },
                    ..
                } => Some(text.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(
            deltas,
            vec!["äöüÄÖÜß 日本語中文한국어€✓ 🚀🔥👨‍👩‍👧‍👦🎉".to_owned()],
            "split multi-byte UTF-8 over OS pipe must arrive completely intact; frames={frames:?}"
        );

        mux.shutdown_and_join();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

// ===========================================================================
// 2. Oversized NDJSON lines (16 MiB valid + > 16 MiB recovery) & CRLF
// ===========================================================================

#[test]
fn adversarial_2_oversized_16mib_and_crlf_framing_and_multiplexer() {
    // A. NdjsonFramer exact 16 MiB valid line (with \n and with split \r\n) + > 16 MiB recovery.
    {
        let mut framer = NdjsonFramer::default();
        assert_eq!(framer.max_line_bytes(), MAX_FRAME_BYTES);

        // Exact 16 MiB payload with CRLF split across two pushes (\r at end of chunk 1, \n in chunk 2).
        let mut exact_cr = vec![b'a'; MAX_FRAME_BYTES];
        exact_cr.push(b'\r');
        let out1 = framer.push(&exact_cr);
        assert!(
            out1.is_empty(),
            "exact 16 MiB + CR without LF must wait for LF"
        );
        let out2 = framer.push(b"\n");
        assert_eq!(out2.len(), 1);
        let line = out2[0]
            .as_ref()
            .expect("exact 16 MiB CRLF line must be valid");
        assert_eq!(line.len(), MAX_FRAME_BYTES);

        // 16 MiB + 1 byte without CR -> must fail with LineTooLarge, then recover on next valid CRLF line.
        let mut too_big = vec![b'x'; MAX_FRAME_BYTES + 1];
        too_big.push(b'\n');
        let err_out = framer.push(&too_big);
        assert_eq!(err_out.len(), 1);
        assert!(
            matches!(
                err_out[0],
                Err(FramingError::LineTooLarge {
                    max
                }) if max == MAX_FRAME_BYTES
            ),
            "16 MiB + 1 must return LineTooLarge, got {:?}",
            err_out[0]
        );

        // Multi-chunk oversized line (> 16 MiB + 4096 bytes) followed immediately by a valid CRLF frame.
        let chunk_half = vec![b'z'; MAX_FRAME_BYTES / 2 + 2048];
        let r1 = framer.push(&chunk_half);
        assert!(r1.is_empty());
        let r2 = framer.push(&chunk_half);
        assert_eq!(r2.len(), 1);
        assert!(matches!(r2[0], Err(FramingError::LineTooLarge { .. })));
        // More discarded garbage, then newline, then valid line with CRLF.
        let r3 = framer.push(b"still-oversized-tail\n{\"recovered\":true}\r\n");
        assert_eq!(
            r3.len(),
            1,
            "must recover cleanly on the very next valid line"
        );
        assert_eq!(r3[0].as_ref().unwrap(), "{\"recovered\":true}");
    }

    // B. NdjsonReader exact 16 MiB valid CRLF + > 16 MiB error + recovery on next CRLF line.
    {
        let prefix = "{\"big\":\"";
        let suffix = "\"}";
        let filler_len = MAX_FRAME_BYTES - prefix.len() - suffix.len();
        let mut stream = Vec::with_capacity(MAX_FRAME_BYTES * 2 + 256);
        stream.extend_from_slice(prefix.as_bytes());
        stream.resize(stream.len() + filler_len, b'b');
        stream.extend_from_slice(suffix.as_bytes());
        stream.extend_from_slice(b"\r\n");

        // Oversized line: MAX_FRAME_BYTES + 64 bytes + \r\n
        stream.resize(stream.len() + MAX_FRAME_BYTES + 64, b'q');
        stream.extend_from_slice(b"\r\n");

        // Valid recovery line with CRLF
        stream.extend_from_slice(b"{\"afterOversized\":42}\r\n");

        let mut reader = NdjsonReader::new(BufReader::new(Cursor::new(stream)));
        let valid_big: Value = reader
            .read_frame()
            .expect("exact 16 MiB JSON frame must succeed")
            .expect("frame 1 present");
        assert_eq!(valid_big["big"].as_str().unwrap().len(), filler_len);

        let err = reader.read_frame::<Value>().unwrap_err();
        assert!(
            matches!(err, FramingError::LineTooLarge { max } if max == MAX_FRAME_BYTES),
            "expected LineTooLarge, got {err:?}"
        );

        let recovered: Value = reader
            .read_frame()
            .expect("must recover on next valid frame after oversized line")
            .expect("recovery frame present");
        assert_eq!(recovered, json!({ "afterOversized": 42 }));
        assert!(reader.read_frame::<Value>().unwrap().is_none());
    }

    // C. Multiplexer::run_streams host oversized line recovery + CRLF + child near-16MiB & >16MiB recovery.
    #[cfg(unix)]
    {
        let tmp = make_temp_dir("adv-oversized-mux");
        let child_script = write_executable_script(
            &tmp,
            "oversized-claude.sh",
            r#"#!/bin/sh
cat >/dev/null
node -e '
const fs = require("node:fs");
fs.writeSync(1, JSON.stringify({ type: "system", subtype: "init", session_id: "sess-big" }) + "\r\n");
// 1. Valid huge line (~15 MiB so wrapped Envelope stays safely under 16 MiB cap) terminated with CRLF
const bigText = "M".repeat(15 * 1024 * 1024);
fs.writeSync(1, JSON.stringify({ type: "assistant", message: { id: "m-big", content: [{ type: "text", text: bigText }] } }) + "\r\n");
// 2. Oversized > 16 MiB line
const overChunk = Buffer.alloc(1024 * 1024, 0x78);
for (let i = 0; i < 16; i++) fs.writeSync(1, overChunk);
fs.writeSync(1, "EXTRA_OVERFLOW_BYTES\n");
// 3. Valid recovery line with CRLF
fs.writeSync(1, JSON.stringify({ type: "assistant", message: { id: "m-rec", content: [{ type: "text", text: "RECOVERED_AFTER_OVERFLOW" }] } }) + "\r\n");
fs.writeSync(1, JSON.stringify({ type: "result", session_id: "sess-big" }) + "\r\n");
'
"#,
        );

        let mux = InteractiveMux::start(DriverRegistry::default_v04());

        // First send an oversized host command line (> 16 MiB) followed by a valid CRLF active_pids command.
        let mut host_over = vec![b'h'; MAX_FRAME_BYTES + 128];
        host_over.extend_from_slice(b"\r\n");
        mux.send_raw(host_over);

        mux.send_envelope_crlf(&Envelope::cmd(
            Some("ping-after-host-over".to_owned()),
            None,
            None,
            Command::ActivePids { chat_id: None },
        ));
        let pong = mux
            .recv_envelope(Duration::from_secs(5))
            .expect("multiplexer must recover after oversized host line");
        assert!(
            matches!(pong, Envelope::Res { ref id, ok: true, .. } if id == "ping-after-host-over"),
            "unexpected frame after host overflow: {pong:?}"
        );

        // Now run the child that emits a ~15 MiB CRLF line, a > 16 MiB line, and a recovery CRLF line.
        mux.send_envelope_crlf(&Envelope::cmd(
            Some("start-big".to_owned()),
            Some("chat-big".to_owned()),
            Some("turn-big".to_owned()),
            Command::StartTurn(Box::new(minimal_start_cmd(
                "claude",
                "big test",
                &tmp.to_string_lossy(),
                Some(child_script.to_string_lossy().into_owned()),
            ))),
        ));

        // Debug builds need ~14s to pipe 32 MiB through the framer; returns early on TurnComplete.
        let frames = mux.recv_until(Duration::from_secs(60), |env| {
            matches!(
                env,
                Envelope::Event {
                    event: StreamEvent::TurnComplete(_),
                    ..
                }
            )
        });

        let mut saw_15mib = false;
        let mut saw_framing_diag = false;
        let mut saw_recovery = false;
        let mut saw_complete = false;
        for f in &frames {
            if let Envelope::Event { event, .. } = f {
                match event {
                    StreamEvent::Delta { text, .. } if text.len() == 15 * 1024 * 1024 => {
                        saw_15mib = true;
                    }
                    StreamEvent::Delta { text, .. }
                        if text.trim() == "RECOVERED_AFTER_OVERFLOW" =>
                    {
                        saw_recovery = true;
                    }
                    StreamEvent::Diagnostic { text, .. }
                        if text.contains("stream framing warning")
                            && text.contains("exceeds maximum frame size") =>
                    {
                        saw_framing_diag = true;
                    }
                    StreamEvent::TurnComplete(_) => saw_complete = true,
                    _ => {}
                }
            }
        }
        assert!(saw_15mib, "15 MiB valid CRLF line must pass end-to-end");
        assert!(
            saw_framing_diag,
            "> 16 MiB child line must emit diagnostic framing warning"
        );
        assert!(
            saw_recovery,
            "child pipe must recover on next valid CRLF line after > 16 MiB overflow"
        );
        assert!(saw_complete, "turn must complete cleanly");

        mux.shutdown_and_join();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

// ===========================================================================
// 3. Interleaved high-volume stderr bursts during active streaming
// ===========================================================================

#[test]
fn adversarial_3_interleaved_stderr_bursts_never_drop_stdout_or_block() {
    #[cfg(unix)]
    {
        let tmp = make_temp_dir("adv-stderr-burst");
        let child_script = write_executable_script(
            &tmp,
            "stderr-burst-claude.sh",
            r#"#!/bin/sh
cat >/dev/null
node -e '
const fs = require("node:fs");
const pad = "S".repeat(200);
fs.writeSync(1, JSON.stringify({ type: "system", subtype: "init", session_id: "sess-burst" }) + "\n");
for (let i = 0; i < 60; i++) {
  // Blast 15 stderr lines (~3.5 KiB) before every single stdout event (total > 200 KiB stderr, > OS pipe buffer).
  let errBurst = "";
  for (let j = 0; j < 15; j++) {
    errBurst += `STDERR_BURST_${i}_${j}:${pad}\n`;
  }
  fs.writeSync(2, errBurst);
  fs.writeSync(1, JSON.stringify({
    type: "assistant",
    message: { id: `m-${i}`, content: [{ type: "text", text: `STDOUT_ITEM_${i}` }] },
  }) + "\n");
}
fs.writeSync(1, JSON.stringify({ type: "result", session_id: "sess-burst" }) + "\n");
'
"#,
        );

        let mux = InteractiveMux::start(DriverRegistry::default_v04());
        mux.send_envelope(&Envelope::cmd(
            Some("start-burst".to_owned()),
            Some("chat-burst".to_owned()),
            Some("turn-burst".to_owned()),
            Command::StartTurn(Box::new(minimal_start_cmd(
                "claude",
                "burst",
                &tmp.to_string_lossy(),
                Some(child_script.to_string_lossy().into_owned()),
            ))),
        ));

        let mut frames = mux.recv_until(Duration::from_secs(10), |env| {
            matches!(
                env,
                Envelope::Event {
                    event: StreamEvent::TurnComplete(_),
                    ..
                }
            )
        });
        // Stderr and stdout are independent OS pipes, so remaining buffered stderr diagnostics
        // may still drain briefly after stdout's `result` triggers TurnComplete.
        while let Some(ev) = mux.recv_envelope(Duration::from_millis(150)) {
            frames.push(ev);
        }

        let mut deltas = Vec::new();
        let mut diagnostics = 0usize;
        let mut saw_complete = false;
        for f in &frames {
            if let Envelope::Event { event, .. } = f {
                match event {
                    StreamEvent::Delta { text, .. } => {
                        assert!(
                            !text.contains("STDERR_BURST_"),
                            "stderr must never leak into Delta events: {text}"
                        );
                        deltas.push(text.trim().to_owned());
                    }
                    StreamEvent::Diagnostic { text, .. } if text.starts_with("STDERR_BURST_") => {
                        diagnostics += 1;
                    }
                    StreamEvent::Error { message, .. } => {
                        panic!("unexpected error event during stderr burst: {message}");
                    }
                    StreamEvent::TurnComplete(_) => saw_complete = true,
                    _ => {}
                }
            }
        }

        let expected: Vec<String> = (0..60).map(|i| format!("STDOUT_ITEM_{i}")).collect();
        assert_eq!(
            deltas, expected,
            "all 60 stdout deltas must arrive in order"
        );
        assert_eq!(
            diagnostics, 900,
            "all 900 stderr lines must arrive as Diagnostic events"
        );
        assert!(saw_complete, "turn must complete without pipe deadlock");

        mux.shutdown_and_join();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

// ===========================================================================
// 4. Double Stop (interrupt x2) and rapid cancel-then-send races
// ===========================================================================

#[test]
fn adversarial_4_double_stop_and_rapid_cancel_then_send_races() {
    #[cfg(unix)]
    {
        let tmp = make_temp_dir("adv-stop-race");
        let child_script = write_executable_script(
            &tmp,
            "slow-race-claude.sh",
            r#"#!/bin/sh
prompt=$(cat)
node -e '
const prompt = process.argv[1] || "";
const write = (o) => process.stdout.write(JSON.stringify(o) + "\n");
write({ type: "system", subtype: "init", session_id: "sess-race" });
if (prompt.includes("SLOW_TURN")) {
  write({ type: "assistant", message: { id: "slow-0", content: [{ type: "text", text: "SLOW_STARTED" }] } });
  let n = 1;
  setInterval(() => {
    write({ type: "assistant", message: { id: `slow-${n}`, content: [{ type: "text", text: `STALE_LEAK_${n++}` }] } });
  }, 15);
} else {
  setTimeout(() => {
    write({ type: "assistant", message: { id: "fast-1", content: [{ type: "text", text: "FRESH_TURN_OK" }] } });
    write({ type: "result", session_id: "sess-race" });
  }, 40);
}
' "$prompt"
"#,
        );

        let mux = InteractiveMux::start(DriverRegistry::default_v04());

        // Part A: Double Stop (two back-to-back stop_turn interrupt commands).
        mux.send_envelope(&Envelope::cmd(
            Some("start-1".to_owned()),
            Some("chat-race".to_owned()),
            Some("turn-1".to_owned()),
            Command::StartTurn(Box::new(minimal_start_cmd(
                "claude",
                "SLOW_TURN",
                &tmp.to_string_lossy(),
                Some(child_script.to_string_lossy().into_owned()),
            ))),
        ));

        let pre_stop = mux.recv_until(Duration::from_secs(5), |env| {
            matches!(
                env,
                Envelope::Event {
                    event: StreamEvent::Delta { text, .. },
                    ..
                } if text == "SLOW_STARTED"
            )
        });
        assert!(
            pre_stop.iter().any(|e| matches!(
                e,
                Envelope::Event {
                    event: StreamEvent::Delta { text, .. },
                    ..
                } if text == "SLOW_STARTED"
            )),
            "slow turn must start"
        );

        // Send TWO stop_turn(interrupt) back-to-back with zero delay!
        mux.send_envelope(&Envelope::cmd(
            Some("stop-a".to_owned()),
            Some("chat-race".to_owned()),
            None,
            Command::StopTurn {
                mode: StopMode::Interrupt,
            },
        ));
        mux.send_envelope(&Envelope::cmd(
            Some("stop-b".to_owned()),
            Some("chat-race".to_owned()),
            None,
            Command::StopTurn {
                mode: StopMode::Interrupt,
            },
        ));

        let stop_frames = mux.recv_until(
            Duration::from_secs(5),
            |env| matches!(env, Envelope::Res { id, ok: true, .. } if id == "stop-b"),
        );
        // Drain briefly to catch any stray duplicate turn_complete.
        let mut extra = Vec::new();
        while let Some(ev) = mux.recv_envelope(Duration::from_millis(120)) {
            extra.push(ev);
        }
        let all_stop: Vec<&Envelope> = stop_frames.iter().chain(extra.iter()).collect();
        let interrupted_completions = all_stop
            .iter()
            .filter(|e| {
                matches!(
                    e,
                    Envelope::Event {
                        event: StreamEvent::TurnComplete(p),
                        ..
                    } if p.interrupted == Some(true)
                )
            })
            .count();
        assert_eq!(
            interrupted_completions, 1,
            "double stop_turn(interrupt) must emit EXACTLY ONE interrupted turn_complete; got {all_stop:?}"
        );

        // Part B: Rapid cancel-then-send race (stop_turn(cancel) immediately followed by start_turn).
        mux.send_envelope(&Envelope::cmd(
            Some("start-slow-2".to_owned()),
            Some("chat-race".to_owned()),
            Some("turn-2-old".to_owned()),
            Command::StartTurn(Box::new(minimal_start_cmd(
                "claude",
                "SLOW_TURN",
                &tmp.to_string_lossy(),
                Some(child_script.to_string_lossy().into_owned()),
            ))),
        ));
        let _ = mux.recv_until(Duration::from_secs(5), |env| {
            matches!(
                env,
                Envelope::Event {
                    event: StreamEvent::Delta { text, .. },
                    ..
                } if text == "SLOW_STARTED"
            )
        });

        // Fire cancel + replacement start back-to-back with zero delay.
        mux.send_envelope(&Envelope::cmd(
            Some("cancel-2".to_owned()),
            Some("chat-race".to_owned()),
            None,
            Command::StopTurn {
                mode: StopMode::Cancel,
            },
        ));
        mux.send_envelope(&Envelope::cmd(
            Some("start-fresh-3".to_owned()),
            Some("chat-race".to_owned()),
            Some("turn-3-new".to_owned()),
            Command::StartTurn(Box::new(minimal_start_cmd(
                "claude",
                "FAST_REPLACEMENT",
                &tmp.to_string_lossy(),
                Some(child_script.to_string_lossy().into_owned()),
            ))),
        ));

        let race_frames = mux.recv_until(Duration::from_secs(6), |env| {
            matches!(
                env,
                Envelope::Event {
                    turn_id: Some(tid),
                    event: StreamEvent::TurnComplete(_),
                    ..
                } if tid == "turn-3-new"
            )
        });

        let new_turn_events: Vec<&StreamEvent> = race_frames
            .iter()
            .filter_map(|e| match e {
                Envelope::Event {
                    turn_id: Some(tid),
                    event,
                    ..
                } if tid == "turn-3-new" => Some(event),
                _ => None,
            })
            .collect();

        for ev in &new_turn_events {
            if let StreamEvent::Delta { text, .. } = ev {
                assert!(
                    !text.contains("STALE_LEAK_") && !text.contains("SLOW_STARTED"),
                    "stale event from cancelled turn leaked into turn-3-new: {text}"
                );
            }
        }
        assert!(
            new_turn_events
                .iter()
                .any(|e| matches!(e, StreamEvent::Delta { text, .. } if text == "FRESH_TURN_OK")),
            "replacement turn must emit FRESH_TURN_OK; got {new_turn_events:?}"
        );
        assert_eq!(
            new_turn_events
                .iter()
                .filter(|e| matches!(e, StreamEvent::TurnComplete(_)))
                .count(),
            1,
            "replacement turn must emit exactly one turn_complete"
        );

        mux.shutdown_and_join();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

/// Switching a chat to another provider kills the old child, whose late pipe EOFs must not be
/// mistaken for the replacement child's (which was then killed before it could reply).
#[cfg(unix)]
#[test]
fn adversarial_4b_provider_switch_ignores_previous_child_eof() {
    let tmp = make_temp_dir("adv-provider-switch");
    let old_child = write_executable_script(&tmp, "old.sh", "#!/bin/sh\nexec sleep 30\n");
    let new_child = write_executable_script(
        &tmp,
        "new.sh",
        r#"#!/bin/sh
cat >/dev/null
sleep 1.5
echo '{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"SWITCHED_OK"}]}}'
echo '{"type":"result","session_id":"sess-switch"}'
"#,
    );
    let mux = InteractiveMux::start(DriverRegistry::default_v04());
    let start = |agent: &str, turn: &str, bin: &std::path::Path| {
        mux.send_envelope(&Envelope::cmd(
            Some(format!("start-{turn}")),
            Some("chat-switch".to_owned()),
            Some(turn.to_owned()),
            Command::StartTurn(Box::new(minimal_start_cmd(
                agent,
                "hi",
                &tmp.to_string_lossy(),
                Some(bin.to_string_lossy().into_owned()),
            ))),
        ));
    };

    start("copilot", "turn-old", &old_child);
    let started = mux.recv_until(
        Duration::from_secs(5),
        |env| matches!(env, Envelope::Res { id, .. } if id == "start-turn-old"),
    );
    assert!(
        started.iter().any(|env| matches!(
            env,
            Envelope::Res { id, result: Some(r), .. }
                if id == "start-turn-old" && r["pids"].as_array().is_some_and(|p| !p.is_empty())
        )),
        "previous provider must have a live child; got {started:?}"
    );

    start("claude", "turn-new", &new_child);
    let frames = mux.recv_until(Duration::from_secs(8), |env| {
        matches!(
            env,
            Envelope::Event { turn_id: Some(t), event: StreamEvent::TurnComplete(_), .. }
                if t == "turn-new"
        )
    });
    let text: String = frames
        .iter()
        .filter_map(|env| match env {
            Envelope::Event {
                event: StreamEvent::Delta { text, .. },
                ..
            } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(text, "SWITCHED_OK");

    mux.shutdown_and_join();
    let _ = std::fs::remove_dir_all(&tmp);
}

// ===========================================================================
// 5. Late approval/question responses after interrupt, completion, or unknown chat
// ===========================================================================

#[test]
fn adversarial_5_late_approval_and_question_responses_rejected_cleanly() {
    #[cfg(unix)]
    {
        let tmp = make_temp_dir("adv-late-approval");
        let child_script = write_executable_script(
            &tmp,
            "approval-claude.sh",
            r#"#!/bin/sh
node -e '
const readline = require("node:readline");
const write = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === "user") {
    const prompt = String(msg.message?.content || "");
    write({ type: "system", subtype: "init", session_id: "sess-appr" });
    if (prompt.includes("ASK_APPROVAL")) {
      write({
        type: "control_request",
        request_id: "req-late-1",
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          description: "Run test",
          input: { command: "echo hi" },
        },
      });
    } else {
      write({ type: "assistant", message: { id: "ok-1", content: [{ type: "text", text: "AFTER_LATE_OK" }] } });
      write({ type: "result", session_id: "sess-appr" });
    }
  }
});
'
"#,
        );

        let mux = InteractiveMux::start(DriverRegistry::default_v04());

        // 1. Send approval & question for a chat that doesn't exist yet -> must reject cleanly.
        mux.send_envelope(&Envelope::cmd(
            Some("appr-nochat".to_owned()),
            Some("nonexistent-chat".to_owned()),
            None,
            Command::RespondApproval(RespondApprovalCommand {
                action_id: "req-ghost".to_owned(),
                option_id: Some("allow_once".to_owned()),
                outcome: None,
                approved: None,
                always: None,
            }),
        ));
        let res1 = mux.recv_envelope(Duration::from_secs(3)).unwrap();
        assert!(
            matches!(res1, Envelope::Res { ref id, ok: false, error: Some(ref e), .. }
                if id == "appr-nochat" && e.code == "APPROVAL_FAILED"),
            "expected APPROVAL_FAILED for unknown chat, got {res1:?}"
        );

        mux.send_envelope(&Envelope::cmd(
            Some("q-nochat".to_owned()),
            Some("nonexistent-chat".to_owned()),
            None,
            Command::RespondQuestion {
                action_id: "q-ghost".to_owned(),
                answers: BTreeMap::from([("Q?".to_owned(), AnswerValue::Single("Yes".to_owned()))]),
            },
        ));
        let res2 = mux.recv_envelope(Duration::from_secs(3)).unwrap();
        assert!(
            matches!(res2, Envelope::Res { ref id, ok: false, error: Some(ref e), .. }
                if id == "q-nochat" && e.code == "QUESTION_FAILED"),
            "expected QUESTION_FAILED for unknown chat, got {res2:?}"
        );

        // 2. Start interactive Claude turn that pauses on approval_required, then interrupt it.
        let mut cmd = minimal_start_cmd(
            "claude",
            "ASK_APPROVAL",
            &tmp.to_string_lossy(),
            Some(child_script.to_string_lossy().into_owned()),
        );
        cmd.interactive = Some(true);
        cmd.permission_mode = Some(PermissionMode::Ask);
        mux.send_envelope(&Envelope::cmd(
            Some("start-appr".to_owned()),
            Some("chat-appr".to_owned()),
            Some("turn-appr-1".to_owned()),
            Command::StartTurn(Box::new(cmd)),
        ));

        let saw_approval = mux.recv_until(Duration::from_secs(5), |env| {
            matches!(
                env,
                Envelope::Event {
                    event: StreamEvent::ApprovalRequired(p),
                    ..
                } if p.action_id == "req-late-1"
            )
        });
        assert!(
            saw_approval.iter().any(|e| matches!(
                e,
                Envelope::Event {
                    event: StreamEvent::ApprovalRequired(p),
                    ..
                } if p.action_id == "req-late-1"
            )),
            "must receive approval_required req-late-1; got {saw_approval:?}"
        );

        // Interrupt the turn BEFORE answering.
        mux.send_envelope(&Envelope::cmd(
            Some("stop-appr".to_owned()),
            Some("chat-appr".to_owned()),
            None,
            Command::StopTurn {
                mode: StopMode::Interrupt,
            },
        ));
        let _ = mux.recv_until(
            Duration::from_secs(5),
            |env| matches!(env, Envelope::Res { id, ok: true, .. } if id == "stop-appr"),
        );

        // 3. Send LATE respond_approval and LATE respond_question for the interrupted turn's actionId.
        mux.send_envelope(&Envelope::cmd(
            Some("late-appr".to_owned()),
            Some("chat-appr".to_owned()),
            None,
            Command::RespondApproval(RespondApprovalCommand {
                action_id: "req-late-1".to_owned(),
                option_id: None,
                outcome: None,
                approved: Some(true),
                always: Some(false),
            }),
        ));
        let late_a = mux.recv_until(
            Duration::from_secs(3),
            |env| matches!(env, Envelope::Res { id, .. } if id == "late-appr"),
        );
        assert!(
            late_a.iter().any(|e| matches!(
                e,
                Envelope::Res { id, ok: false, error: Some(err), .. }
                    if id == "late-appr" && err.code == "APPROVAL_FAILED"
            )),
            "late respond_approval after interrupt must fail cleanly with APPROVAL_FAILED; got {late_a:?}"
        );

        mux.send_envelope(&Envelope::cmd(
            Some("late-q".to_owned()),
            Some("chat-appr".to_owned()),
            None,
            Command::RespondQuestion {
                action_id: "req-late-1".to_owned(),
                answers: BTreeMap::from([("Q".to_owned(), AnswerValue::Single("A".to_owned()))]),
            },
        ));
        let late_q = mux.recv_until(
            Duration::from_secs(3),
            |env| matches!(env, Envelope::Res { id, .. } if id == "late-q"),
        );
        assert!(
            late_q.iter().any(|e| matches!(
                e,
                Envelope::Res { id, ok: false, error: Some(err), .. }
                    if id == "late-q" && err.code == "QUESTION_FAILED"
            )),
            "late respond_question after interrupt must fail cleanly with QUESTION_FAILED; got {late_q:?}"
        );

        // 4. Verify zero state corruption: follow-up turn on same chatId succeeds cleanly,
        //    and a late approval sent AFTER completion is also rejected cleanly.
        let mut cmd2 = minimal_start_cmd(
            "claude",
            "CLEAN_FOLLOWUP",
            &tmp.to_string_lossy(),
            Some(child_script.to_string_lossy().into_owned()),
        );
        cmd2.interactive = Some(true);
        mux.send_envelope(&Envelope::cmd(
            Some("start-followup".to_owned()),
            Some("chat-appr".to_owned()),
            Some("turn-appr-2".to_owned()),
            Command::StartTurn(Box::new(cmd2)),
        ));
        let follow = mux.recv_until(Duration::from_secs(5), |env| {
            matches!(
                env,
                Envelope::Event {
                    turn_id: Some(tid),
                    event: StreamEvent::TurnComplete(_),
                    ..
                } if tid == "turn-appr-2"
            )
        });
        assert!(
            follow.iter().any(|e| matches!(
                e,
                Envelope::Event {
                    event: StreamEvent::Delta { text, .. },
                    ..
                } if text == "AFTER_LATE_OK"
            )),
            "follow-up turn after late approval/question must succeed; got {follow:?}"
        );

        mux.send_envelope(&Envelope::cmd(
            Some("post-complete-appr".to_owned()),
            Some("chat-appr".to_owned()),
            None,
            Command::RespondApproval(RespondApprovalCommand {
                action_id: "req-late-1".to_owned(),
                option_id: Some("reject_once".to_owned()),
                outcome: None,
                approved: None,
                always: None,
            }),
        ));
        let post = mux.recv_until(
            Duration::from_secs(3),
            |env| matches!(env, Envelope::Res { id, .. } if id == "post-complete-appr"),
        );
        assert!(post.iter().any(|e| matches!(
            e,
            Envelope::Res { id, ok: false, error: Some(err), .. }
                if id == "post-complete-appr" && err.code == "APPROVAL_FAILED"
        )));

        mux.shutdown_and_join();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

// ===========================================================================
// 8a. ACP Readiness — Multiplexer neutrality (zero provider-specific branches)
// ===========================================================================

#[test]
fn adversarial_8a_multiplexer_is_strictly_provider_neutral() {
    let source = include_str!("../src/multiplexer.rs");
    let non_test_code = source.split("#[cfg(test)]").next().unwrap_or(source);
    let forbidden_tokens = [
        "ClaudeDriver",
        "CopilotDriver",
        "CodexAppServerDriver",
        "GeminiDriver",
        "clanker_stream::claude",
        "clanker_stream::copilot",
        "clanker_stream::codex",
        "clanker_stream::gemini",
        "codex_server",
        "\"claude\"",
        "\"copilot\"",
        "\"codex\"",
        "\"gemini\"",
        "\"agy\"",
    ];
    for token in forbidden_tokens {
        assert!(
            !non_test_code.contains(token),
            "multiplexer.rs non-test code must stay strictly provider-neutral (found `{token}`)"
        );
    }
}

// ===========================================================================
// 8b. ACP Readiness — Custom mock ACP ProviderDriver end-to-end via Multiplexer
// ===========================================================================

struct MockAcpDriver {
    active: bool,
    peer: JsonRpcPeer,
    pending_approval_id: Option<String>,
    pending_cap_text: Option<String>,
}

impl MockAcpDriver {
    fn new() -> Self {
        Self {
            active: false,
            peer: JsonRpcPeer::new(WireDialect::JsonRpc2),
            pending_approval_id: None,
            pending_cap_text: None,
        }
    }
}

impl ProviderDriver for MockAcpDriver {
    fn id(&self) -> &str {
        "acp-mock"
    }

    fn is_active(&self) -> bool {
        self.active
    }

    fn start_turn(&mut self, req: &DriverTurnRequest) -> Result<Vec<DriverAction>, DriverError> {
        self.active = true;
        let mut actions = Vec::new();
        if let Some(bin) = &req.cmd.binary_path {
            actions.push(DriverAction::Spawn(SpawnSpec {
                command: bin.clone(),
                args: Vec::new(),
                input: String::new(),
                keep_stdin_open: true,
                cwd: req.cmd.cwd.clone(),
                env: BTreeMap::new(),
            }));
            // Exercise DriverAction::SendJsonRpc (must write JSON-RPC 2.0 to child stdin)
            // while tracking the pending request in `self.peer`.
            let (req_id, _) = self
                .peer
                .prepare_request("session/prompt", json!({ "prompt": req.cmd.prompt }))
                .map_err(|e| DriverError::Protocol(e.to_string()))?;
            actions.push(DriverAction::SendJsonRpc(JsonRpcMessage::Request {
                id: req_id,
                method: "session/prompt".to_owned(),
                params: Some(json!({ "prompt": req.cmd.prompt })),
            }));
        }

        // Emit ACP-only session updates immediately to prove zero multiplexer coupling.
        actions.push(DriverAction::Emit(StreamEvent::ModeChange {
            mode_id: "architect".to_owned(),
            available_modes: Some(vec![ModeInfo {
                id: "architect".to_owned(),
                name: "Architect".to_owned(),
                description: Some("Plan before editing".to_owned()),
                extra: BTreeMap::from([("acpCustomBadge".to_owned(), json!("beta"))]),
            }]),
            agent: Some("acp-mock".to_owned()),
            extra: BTreeMap::from([("acpProtocolRev".to_owned(), json!("1.0-draft"))]),
        }));
        actions.push(DriverAction::Emit(StreamEvent::Plan {
            entries: vec![PlanEntry {
                content: "Verify ACP driver pluggability".to_owned(),
                priority: Some(PlanPriority::High),
                status: PlanStatus::InProgress,
                extra: BTreeMap::from([("stepKey".to_owned(), json!("acp-step-1"))]),
            }],
            agent: Some("acp-mock".to_owned()),
            extra: BTreeMap::new(),
        }));
        actions.push(DriverAction::Emit(StreamEvent::AvailableCommands {
            commands: vec![AvailableCommand {
                name: "review".to_owned(),
                description: Some("Run ACP review".to_owned()),
                input: None,
                extra: BTreeMap::from([("category".to_owned(), json!("acp"))]),
            }],
            agent: Some("acp-mock".to_owned()),
            extra: BTreeMap::new(),
        }));

        Ok(actions)
    }

    fn feed_stdout(&mut self, line: &str) -> Vec<DriverAction> {
        let Ok(rpc) = self.peer.feed_line(line) else {
            return Vec::new();
        };
        match rpc {
            IncomingRpc::ServerRequest { id, method, params } if method == "fs/read_text_file" => {
                vec![DriverAction::RequestCapability {
                    id: id.to_string(),
                    method,
                    params,
                }]
            }
            IncomingRpc::ServerRequest { id, method, params }
                if method == "session/request_permission" =>
            {
                let action_id = format!("acp-perm-{id}");
                self.pending_approval_id = Some(action_id.clone());
                vec![DriverAction::Emit(StreamEvent::ApprovalRequired(Box::new(
                    ApprovalRequiredPayload {
                        action_id,
                        tool: Some("Edit".to_owned()),
                        tool_id: Some("call-acp-1".to_owned()),
                        description: params
                            .get("title")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned),
                        kind: Some(ToolKind::Edit),
                        locations: Some(vec![ToolLocation {
                            path: "src/lib.rs".to_owned(),
                            line: Some(12),
                            extra: BTreeMap::from([("endLine".to_owned(), json!(24))]),
                        }]),
                        options: Some(vec![
                            ApprovalOption {
                                option_id: "allow_once".to_owned(),
                                name: "Allow once".to_owned(),
                                kind: ApprovalOptionKind::AllowOnce,
                                extra: BTreeMap::new(),
                            },
                            ApprovalOption {
                                option_id: "reject_once".to_owned(),
                                name: "Reject".to_owned(),
                                kind: ApprovalOptionKind::RejectOnce,
                                extra: BTreeMap::new(),
                            },
                        ]),
                        agent: Some("acp-mock".to_owned()),
                        extra: BTreeMap::from([("acpRequestId".to_owned(), json!(id.to_string()))]),
                        ..Default::default()
                    },
                )))]
            }
            IncomingRpc::Notification { method, params } if method == "session/update" => {
                let text = params
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let prefix = self
                    .pending_cap_text
                    .as_deref()
                    .map(|c| format!("[cap:{c}] "))
                    .unwrap_or_default();
                vec![DriverAction::Emit(StreamEvent::Delta {
                    text: format!("{prefix}{text}"),
                    model: None,
                    agent: Some("acp-mock".to_owned()),
                    agy_quota_error: None,
                    extra: BTreeMap::from([("acpStreamSeq".to_owned(), json!(7))]),
                })]
            }
            IncomingRpc::Response { result, .. } => {
                let stop_reason = match result.get("stopReason").and_then(Value::as_str) {
                    Some("max_tokens") => Some(StopReason::MaxTokens),
                    _ => Some(StopReason::EndTurn),
                };
                self.active = false;
                vec![
                    DriverAction::CloseStdin,
                    DriverAction::Emit(StreamEvent::TurnComplete(Box::new(TurnCompletePayload {
                        agent: Some("acp-mock".to_owned()),
                        stop_reason,
                        extra: BTreeMap::from([("acpFinalized".to_owned(), json!(true))]),
                        ..Default::default()
                    }))),
                ]
            }
            _ => Vec::new(),
        }
    }

    fn feed_stderr(&mut self, _line: &str) -> Vec<DriverAction> {
        Vec::new()
    }

    fn feed_capability_response(
        &mut self,
        id: &str,
        ok: bool,
        payload: Value,
    ) -> Vec<DriverAction> {
        let content = if ok {
            payload
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or("ok")
                .to_owned()
        } else {
            "cap_err".to_owned()
        };
        self.pending_cap_text = Some(content.clone());
        let rpc_id = id
            .parse::<i64>()
            .map(JsonRpcId::Number)
            .unwrap_or_else(|_| JsonRpcId::String(id.to_owned()));
        vec![DriverAction::SendJsonRpc(JsonRpcMessage::Response {
            id: rpc_id,
            result: json!({ "content": content }),
        })]
    }

    fn respond_approval(
        &mut self,
        cmd: &RespondApprovalCommand,
    ) -> Result<Vec<DriverAction>, DriverError> {
        if self.pending_approval_id.as_deref() != Some(cmd.action_id.as_str()) {
            return Err(DriverError::InvalidState(format!(
                "unknown ACP approval {}",
                cmd.action_id
            )));
        }
        self.pending_approval_id = None;
        let opt = cmd
            .option_id
            .clone()
            .unwrap_or_else(|| "allow_once".to_owned());
        Ok(vec![DriverAction::SendJsonRpc(JsonRpcMessage::Response {
            id: JsonRpcId::String("perm-1".to_owned()),
            result: json!({ "outcome": { "outcome": "selected", "optionId": opt } }),
        })])
    }

    fn cancel(&mut self, interrupt: bool) -> Vec<DriverAction> {
        let was = self.active;
        self.active = false;
        self.pending_approval_id = None;
        let mut actions = vec![DriverAction::KillChild];
        if interrupt && was {
            actions.push(DriverAction::Emit(StreamEvent::TurnComplete(Box::new(
                TurnCompletePayload {
                    agent: Some("acp-mock".to_owned()),
                    interrupted: Some(true),
                    stop_reason: Some(StopReason::Cancelled),
                    ..Default::default()
                },
            ))));
        }
        actions
    }

    fn finish(&mut self, _status: DriverFinish) -> Vec<DriverAction> {
        Vec::new()
    }
}

#[test]
fn adversarial_8b_custom_mock_acp_driver_runs_end_to_end_in_multiplexer() {
    #[cfg(unix)]
    {
        let tmp = make_temp_dir("adv-acp-mock");
        let fake_acp_agent = write_executable_script(
            &tmp,
            "fake-acp-agent.sh",
            r#"#!/bin/sh
node -e '
const readline = require("node:readline");
const write = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
const rl = readline.createInterface({ input: process.stdin });
let promptReqId = null;
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.jsonrpc !== "2.0") {
    process.stderr.write("EXPECTED_JSONRPC_2_0\n");
    process.exit(2);
  }
  if (msg.method === "session/prompt") {
    promptReqId = msg.id;
    // 1. Send a server->client capability request AND immediately emit a session/update
    //    so we prove Multiplexer pauses stdout until the capability response arrives!
    write({ id: 77, method: "fs/read_text_file", params: { path: "README.md" } });
    write({ method: "session/update", params: { text: "AFTER_CAP_PAUSED_LINE" } });
  } else if (msg.id === 77 && msg.result) {
    // 2. Request permission from user via ACP optionId
    write({ id: "perm-1", method: "session/request_permission", params: { title: "Apply ACP edit" } });
  } else if (msg.id === "perm-1" && msg.result) {
    // 3. Finish prompt with stopReason: end_turn
    write({ id: promptReqId, result: { stopReason: "end_turn" } });
  }
});
'
"#,
        );

        let mut registry = DriverRegistry::new();
        registry.register("acp-mock", || Box::new(MockAcpDriver::new()));
        assert_eq!(registry.provider_ids(), vec!["acp-mock".to_owned()]);

        let mux = InteractiveMux::start(registry);
        mux.send_envelope(&Envelope::cmd(
            Some("acp-start".to_owned()),
            Some("chat-acp".to_owned()),
            Some("turn-acp-1".to_owned()),
            Command::StartTurn(Box::new(minimal_start_cmd(
                "acp-mock",
                "Run ACP lifecycle",
                &tmp.to_string_lossy(),
                Some(fake_acp_agent.to_string_lossy().into_owned()),
            ))),
        ));

        // Wait for capability request from our mock ACP driver.
        let before_cap = mux.recv_until(
            Duration::from_secs(5),
            |env| matches!(env, Envelope::Req { method, .. } if method == "fs/read_text_file"),
        );
        let cap_req_id = before_cap
            .iter()
            .find_map(|e| match e {
                Envelope::Req { id, method, .. } if method == "fs/read_text_file" => {
                    Some(id.clone())
                }
                _ => None,
            })
            .expect("multiplexer must forward custom fs/read_text_file Req");

        // Reply to capability request.
        mux.send_envelope(&Envelope::ok_res(
            cap_req_id,
            json!({ "content": "HELLO_FROM_HOST_FS" }),
        ));

        // Wait for ACP approval_required.
        let before_perm = mux.recv_until(Duration::from_secs(5), |env| {
            matches!(
                env,
                Envelope::Event {
                    event: StreamEvent::ApprovalRequired(_),
                    ..
                }
            )
        });
        let action_id = before_perm
            .iter()
            .find_map(|e| match e {
                Envelope::Event {
                    event: StreamEvent::ApprovalRequired(p),
                    ..
                } => Some(p.action_id.clone()),
                _ => None,
            })
            .expect("must receive ACP approval_required");

        // Respond using ACP optionId.
        mux.send_envelope(&Envelope::cmd(
            Some("acp-approve".to_owned()),
            Some("chat-acp".to_owned()),
            None,
            Command::RespondApproval(RespondApprovalCommand {
                action_id,
                option_id: Some("allow_once".to_owned()),
                outcome: None,
                approved: None,
                always: None,
            }),
        ));

        let after_perm = mux.recv_until(Duration::from_secs(5), |env| {
            matches!(
                env,
                Envelope::Event {
                    event: StreamEvent::TurnComplete(_),
                    ..
                }
            )
        });

        let all: Vec<&Envelope> = before_cap
            .iter()
            .chain(before_perm.iter())
            .chain(after_perm.iter())
            .collect();

        assert!(all.iter().any(|e| matches!(
            e,
            Envelope::Event {
                event: StreamEvent::ModeChange { mode_id, extra, .. },
                ..
            } if mode_id == "architect" && extra.get("acpProtocolRev") == Some(&json!("1.0-draft"))
        )));
        assert!(all.iter().any(|e| matches!(
            e,
            Envelope::Event {
                event: StreamEvent::Plan { entries, .. },
                ..
            } if entries.len() == 1 && entries[0].extra.get("stepKey") == Some(&json!("acp-step-1"))
        )));
        assert!(all.iter().any(|e| matches!(
            e,
            Envelope::Event {
                event: StreamEvent::AvailableCommands { commands, .. },
                ..
            } if commands.len() == 1 && commands[0].name == "review"
        )));
        // Crucial assertion: paused stdout was delivered AFTER capability response populated pending_cap_text!
        assert!(
            all.iter().any(|e| matches!(
                e,
                Envelope::Event {
                    event: StreamEvent::Delta { text, extra, .. },
                    ..
                } if text == "[cap:HELLO_FROM_HOST_FS] AFTER_CAP_PAUSED_LINE"
                    && extra.get("acpStreamSeq") == Some(&json!(7))
            )),
            "paused stdout must drain AFTER capability response; all={all:?}"
        );
        assert!(all.iter().any(|e| matches!(
            e,
            Envelope::Event {
                event: StreamEvent::TurnComplete(p),
                ..
            } if p.stop_reason == Some(StopReason::EndTurn)
                && p.extra.get("acpFinalized") == Some(&json!(true))
        )));

        mux.shutdown_and_join();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

// ===========================================================================
// 8c. ACP Readiness — JsonRpcPeer bidirectional requests & out-of-order responses
// ===========================================================================

#[test]
fn adversarial_8c_jsonrpc_peer_bidirectional_and_out_of_order_responses() {
    for dialect in [WireDialect::JsonRpc2, WireDialect::CodexAppServer] {
        let mut peer = JsonRpcPeer::new(dialect);
        assert_eq!(peer.dialect(), dialect);

        let (id1, line1) = peer
            .prepare_request("initialize", json!({ "protocolVersion": 1 }))
            .unwrap();
        let (id2, line2) = peer
            .prepare_request("session/new", json!({ "cwd": "/tmp" }))
            .unwrap();
        let (id3, line3) = peer
            .prepare_request("session/prompt", json!({ "text": "hello 🚀" }))
            .unwrap();
        assert_eq!(peer.pending_count(), 3);

        // Verify wire dialect formatting.
        for line in [&line1, &line2, &line3] {
            assert!(line.ends_with('\n'));
            let v: Value = serde_json::from_str(line).unwrap();
            if dialect == WireDialect::JsonRpc2 {
                assert_eq!(v.get("jsonrpc"), Some(&json!("2.0")));
            } else {
                assert!(v.get("jsonrpc").is_none());
            }
        }

        // Build an adversarial interleaved inbound stream:
        // 1. Out-of-order response for id3 FIRST
        // 2. Server -> Client request that REUSES the same ID as pending id2! (must NOT clobber pending id2)
        // 3. Server -> Client request with string ID + multi-byte UTF-8
        // 4. ErrorResponse for id1
        // 5. Notification (session/update)
        // 6. Delayed Response for id2 (must still match "session/new"!)
        // 7. Duplicate Response for id1 & completely unknown id 999 -> UnmatchedResponse
        let id1_json = serde_json::to_value(&id1).unwrap();
        let id2_json = serde_json::to_value(&id2).unwrap();
        let id3_json = serde_json::to_value(&id3).unwrap();

        let frames = [
            json!({ "jsonrpc": "2.0", "id": id3_json, "result": { "stopReason": "end_turn" } }),
            json!({ "jsonrpc": "2.0", "id": id2_json, "method": "session/request_permission", "params": { "tool": "Edit" } }),
            json!({ "jsonrpc": "2.0", "id": "srv-utf8-99", "method": "fs/read_text_file", "params": { "path": "äöü/日本語/🚀.txt" } }),
            json!({ "jsonrpc": "2.0", "id": id1_json, "error": { "code": -32603, "message": "init boom" } }),
            json!({ "jsonrpc": "2.0", "method": "session/update", "params": { "delta": "hi" } }),
            json!({ "jsonrpc": "2.0", "id": id2_json, "result": { "sessionId": "sess-2" } }),
            json!({ "jsonrpc": "2.0", "id": id1_json, "result": { "duplicate": true } }),
            json!({ "jsonrpc": "2.0", "id": 999, "result": {} }),
        ];

        let mut wire = Vec::new();
        for (idx, frame) in frames.iter().enumerate() {
            wire.extend_from_slice(serde_json::to_string(frame).unwrap().as_bytes());
            wire.extend_from_slice(if idx % 2 == 0 { b"\r\n" } else { b"\n" });
        }

        // Feed byte-by-byte through JsonRpcPeer::feed_bytes to also prove UTF-8 + CRLF safety.
        let mut received = Vec::new();
        for b in &wire {
            for res in peer.feed_bytes(&[*b]) {
                received.push(res.expect("valid JSON-RPC frame"));
            }
        }
        assert_eq!(received.len(), 8);

        assert_eq!(
            received[0],
            IncomingRpc::Response {
                id: id3.clone(),
                method: "session/prompt".to_owned(),
                result: json!({ "stopReason": "end_turn" }),
            }
        );
        assert_eq!(
            received[1],
            IncomingRpc::ServerRequest {
                id: id2.clone(),
                method: "session/request_permission".to_owned(),
                params: json!({ "tool": "Edit" }),
            }
        );
        assert_eq!(
            received[2],
            IncomingRpc::ServerRequest {
                id: JsonRpcId::String("srv-utf8-99".to_owned()),
                method: "fs/read_text_file".to_owned(),
                params: json!({ "path": "äöü/日本語/🚀.txt" }),
            }
        );
        assert!(matches!(
            &received[3],
            IncomingRpc::ErrorResponse { id, method, error }
                if id == &id1 && method == "initialize" && error.code == -32603
        ));
        assert_eq!(
            received[4],
            IncomingRpc::Notification {
                method: "session/update".to_owned(),
                params: json!({ "delta": "hi" }),
            }
        );
        assert_eq!(
            received[5],
            IncomingRpc::Response {
                id: id2.clone(),
                method: "session/new".to_owned(),
                result: json!({ "sessionId": "sess-2" }),
            }
        );
        assert_eq!(received[6], IncomingRpc::UnmatchedResponse { id: id1 });
        assert_eq!(
            received[7],
            IncomingRpc::UnmatchedResponse {
                id: JsonRpcId::Number(999)
            }
        );
        assert_eq!(peer.pending_count(), 0);

        // Verify encoding bidirectional replies to server requests.
        let ok_reply = peer
            .encode_response(
                JsonRpcId::String("srv-utf8-99".to_owned()),
                json!({ "content": "ok" }),
            )
            .unwrap();
        let ok_val: Value = serde_json::from_str(&ok_reply).unwrap();
        assert_eq!(ok_val["id"], json!("srv-utf8-99"));
        assert_eq!(ok_val["result"]["content"], json!("ok"));
        assert_eq!(
            ok_val.get("jsonrpc").is_some(),
            dialect == WireDialect::JsonRpc2
        );

        let err_reply = peer
            .encode_error(JsonRpcId::Number(42), -32601, "unsupported")
            .unwrap();
        let err_val: Value = serde_json::from_str(&err_reply).unwrap();
        assert_eq!(err_val["id"], json!(42));
        assert_eq!(err_val["error"]["code"], json!(-32601));

        // Verify drain_pending clears remaining in-flight requests cleanly.
        let _ = peer.prepare_request("stale/req", json!({})).unwrap();
        assert_eq!(peer.pending_count(), 1);
        let drained = peer.drain_pending();
        assert_eq!(drained.len(), 1);
        assert_eq!(peer.pending_count(), 0);
    }
}

// ===========================================================================
// 8d. ACP Readiness — Unknown optional event fields round-trip losslessly
// ===========================================================================

#[test]
fn adversarial_8d_unknown_optional_acp_event_fields_roundtrip_losslessly() {
    let sample_envelopes = vec![
        json!({
            "v": 1,
            "kind": "event",
            "chatId": "chat-rt",
            "turnId": "turn-rt",
            "event": {
                "type": "delta",
                "text": "hello",
                "agent": "acp-mock",
                "acpMeta": { "chunkSeq": 42, "annotations": ["citation", "math"] },
                "futureFlag": true
            }
        }),
        json!({
            "v": 1,
            "kind": "event",
            "chatId": "chat-rt",
            "turnId": "turn-rt",
            "event": {
                "type": "tool_start",
                "toolId": "tc-1",
                "name": "Edit",
                "title": "Edit main.rs",
                "kind": "edit",
                "status": "in_progress",
                "locations": [
                    { "path": "src/main.rs", "line": 10, "endLine": 25, "column": 4 }
                ],
                "content": [
                    { "type": "diff", "path": "src/main.rs", "oldText": "a", "newText": "b", "hunkCount": 1 }
                ],
                "acpRawInput": { "nested": [1, 2, 3] }
            }
        }),
        json!({
            "v": 1,
            "kind": "event",
            "chatId": "chat-rt",
            "event": {
                "type": "approval_required",
                "actionId": "act-1",
                "tool": "Bash",
                "options": [
                    { "optionId": "allow_once", "name": "Allow", "kind": "allow_once", "hotkey": "y" }
                ],
                "acpUrgency": "high"
            }
        }),
        json!({
            "v": 1,
            "kind": "event",
            "chatId": "chat-rt",
            "event": {
                "type": "plan",
                "entries": [
                    { "content": "Ship v0.5 ACP", "priority": "high", "status": "in_progress", "owner": "agent" }
                ],
                "planRevision": 3
            }
        }),
        json!({
            "v": 1,
            "kind": "event",
            "chatId": "chat-rt",
            "event": {
                "type": "mode_change",
                "modeId": "code",
                "availableModes": [
                    { "id": "code", "name": "Code", "icon": "terminal" }
                ],
                "triggeredBy": "agent"
            }
        }),
        json!({
            "v": 1,
            "kind": "event",
            "chatId": "chat-rt",
            "event": {
                "type": "available_commands",
                "commands": [
                    { "name": "compact", "description": "Compact context", "input": { "hint": "<focus>", "optional": true }, "scope": "session" }
                ],
                "catalogVersion": 2
            }
        }),
        json!({
            "v": 1,
            "kind": "event",
            "chatId": "chat-rt",
            "turnId": "turn-rt",
            "event": {
                "type": "turn_complete",
                "agent": "acp-mock",
                "stopReason": "end_turn",
                "acpSessionMetrics": { "latencyMs": 123, "cached": true }
            }
        }),
    ];

    // Round-trip every envelope through serde + NdjsonWriter + NdjsonReader and assert byte-level JSON equality.
    let mut buf = Vec::new();
    {
        let mut writer = NdjsonWriter::new(&mut buf);
        for raw in &sample_envelopes {
            let env: Envelope = serde_json::from_value(raw.clone())
                .expect("forward-compatible ACP envelope must deserialize");
            writer.write_frame(&env).expect("write envelope");
        }
    }

    let mut reader = NdjsonReader::new(BufReader::new(Cursor::new(buf)));
    for expected in &sample_envelopes {
        let roundtripped: Envelope = reader
            .read_frame()
            .expect("read roundtripped frame")
            .expect("frame present");
        let actual = serde_json::to_value(&roundtripped).expect("serialize back to Value");
        assert_eq!(
            &actual, expected,
            "unknown optional ACP fields must round-trip without any loss"
        );
    }
    assert!(reader.read_frame::<Envelope>().unwrap().is_none());

    // Also verify typed construction with extra fields on ToolStartPayload survives roundtrip.
    let typed = Envelope::event(
        "chat-typed",
        Some("turn-typed".to_owned()),
        StreamEvent::ToolStart(Box::new(ToolStartPayload {
            tool_id: Some("t-9".to_owned()),
            name: "Search".to_owned(),
            kind: Some(ToolKind::Search),
            status: Some(ToolStatus::Pending),
            extra: BTreeMap::from([("acpExtensionField".to_owned(), json!({ "k": "v" }))]),
            ..Default::default()
        })),
    );
    let encoded = serde_json::to_value(&typed).unwrap();
    assert_eq!(encoded["event"]["acpExtensionField"], json!({ "k": "v" }));
}
