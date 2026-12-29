//! Native microphone discovery and capture CLI (`clankerd audio-devices`, `clankerd audio-capture`).
//!
//! Eliminates the external `ffmpeg` dependency for macOS voice dictation while speaking the exact
//! contract `packages/voice-router/lib/native-capture.cts` expects:
//! - 16 kHz, 1-channel (mono), 16-bit signed little-endian PCM streamed continuously to `stdout`.
//! - Optional segmented RIFF/WAVE recording (`seg-000.wav`, `seg-001.wav`, ...) every `--segment-seconds`.
//! - Graceful stop on `'q'` / EOF on `stdin`, `SIGTERM`/`SIGINT`, or `stdout` `BrokenPipe`,
//!   always patching the active WAV header before exit.

use std::fs::{self, File};
#[cfg(target_os = "macos")]
use std::io::Read;
use std::io::{self, BufWriter, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "macos")]
use std::sync::Arc;

use serde::Serialize;

pub const SAMPLE_RATE: u32 = 16_000;
pub const CHANNELS: u16 = 1;
pub const BITS_PER_SAMPLE: u16 = 16;
pub const BYTES_PER_SAMPLE: usize = (CHANNELS as usize) * ((BITS_PER_SAMPLE as usize) / 8);
pub const BYTES_PER_SECOND: u64 = (SAMPLE_RATE as u64) * (BYTES_PER_SAMPLE as u64);
pub const DEFAULT_SEGMENT_SECONDS: u32 = 300;
const WAV_HEADER_BYTES: usize = 44;
// Flush segment files roughly once per second so a hard kill loses at most ~1 s of audio.
const SEGMENT_FLUSH_INTERVAL_BYTES: u64 = BYTES_PER_SECOND;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AudioInputDevice {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AudioDevicesReport {
    #[serde(rename = "defaultId")]
    pub default_id: Option<String>,
    pub devices: Vec<AudioInputDevice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permission: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CaptureArgs {
    pub device: Option<String>,
    pub dir: Option<PathBuf>,
    pub segment_seconds: u32,
    pub monitor: bool,
}

pub fn parse_capture_args(args: &[String]) -> Result<CaptureArgs, String> {
    let mut device: Option<String> = None;
    let mut dir: Option<PathBuf> = None;
    let mut segment_seconds = DEFAULT_SEGMENT_SECONDS;
    let mut monitor = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--monitor" => {
                monitor = true;
                i += 1;
            }
            "--device" => {
                let value = args
                    .get(i + 1)
                    .ok_or_else(|| "missing value after --device".to_owned())?;
                if !value.is_empty() && value != "default" {
                    device = Some(value.clone());
                }
                i += 2;
            }
            "--dir" => {
                let value = args
                    .get(i + 1)
                    .ok_or_else(|| "missing value after --dir".to_owned())?;
                if value.is_empty() {
                    return Err("--dir cannot be empty".to_owned());
                }
                dir = Some(PathBuf::from(value));
                i += 2;
            }
            "--segment-seconds" => {
                let value = args
                    .get(i + 1)
                    .ok_or_else(|| "missing value after --segment-seconds".to_owned())?;
                let parsed: u32 = value
                    .parse()
                    .map_err(|_| format!("invalid --segment-seconds value: {value}"))?;
                if parsed == 0 {
                    return Err("--segment-seconds must be at least 1".to_owned());
                }
                segment_seconds = parsed;
                i += 2;
            }
            other => {
                return Err(format!("unknown audio-capture option: {other}"));
            }
        }
    }

    if !monitor && dir.is_none() {
        return Err("audio-capture requires either --dir <folder> or --monitor".to_owned());
    }
    if monitor && dir.is_some() {
        return Err("--monitor and --dir cannot be used together".to_owned());
    }

    Ok(CaptureArgs {
        device,
        dir,
        segment_seconds,
        monitor,
    })
}

/// Encodes a standard 44-byte RIFF/WAVE header for 16 kHz, 1-channel, 16-bit signed LE PCM.
pub fn encode_wav_header(data_bytes: u32) -> [u8; WAV_HEADER_BYTES] {
    let mut header = [0u8; WAV_HEADER_BYTES];
    let riff_size = data_bytes.saturating_add(36);
    let byte_rate = SAMPLE_RATE * (BYTES_PER_SAMPLE as u32);
    let block_align = BYTES_PER_SAMPLE as u16;

    header[0..4].copy_from_slice(b"RIFF");
    header[4..8].copy_from_slice(&riff_size.to_le_bytes());
    header[8..12].copy_from_slice(b"WAVE");
    header[12..16].copy_from_slice(b"fmt ");
    header[16..20].copy_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
    header[20..22].copy_from_slice(&1u16.to_le_bytes()); // format = 1 (PCM)
    header[22..24].copy_from_slice(&CHANNELS.to_le_bytes());
    header[24..28].copy_from_slice(&SAMPLE_RATE.to_le_bytes());
    header[28..32].copy_from_slice(&byte_rate.to_le_bytes());
    header[32..34].copy_from_slice(&block_align.to_le_bytes());
    header[34..36].copy_from_slice(&BITS_PER_SAMPLE.to_le_bytes());
    header[36..40].copy_from_slice(b"data");
    header[40..44].copy_from_slice(&data_bytes.to_le_bytes());
    header
}

/// Writes consecutive 16 kHz mono s16le WAV files (`seg-000.wav`, `seg-001.wav`, ...) into `dir`.
///
/// Files are opened lazily on the first non-empty PCM write so a failed start leaves no stub file.
/// Each rollover patches the completed file's RIFF and `data` chunk sizes cleanly so downstream
/// pipeline watchers only ever see valid WAVs once a segment rolls over or recording stops.
pub struct WavSegmentWriter {
    dir: PathBuf,
    max_segment_bytes: u64,
    segment_index: u32,
    current: Option<ActiveSegment>,
    bytes_since_flush: u64,
}

struct ActiveSegment {
    writer: BufWriter<File>,
    data_bytes: u64,
}

impl WavSegmentWriter {
    pub fn new(dir: PathBuf, segment_seconds: u32) -> io::Result<Self> {
        fs::create_dir_all(&dir)?;
        // Cap below u32::MAX - 36 so RIFF chunk sizes never overflow 32-bit WAV headers.
        let max_wav_data = u64::from(u32::MAX - 64);
        let requested = u64::from(segment_seconds.max(1)).saturating_mul(BYTES_PER_SECOND);
        let aligned_max =
            (requested.min(max_wav_data) / (BYTES_PER_SAMPLE as u64)) * (BYTES_PER_SAMPLE as u64);
        Ok(Self {
            dir,
            max_segment_bytes: aligned_max.max(BYTES_PER_SAMPLE as u64),
            segment_index: 0,
            current: None,
            bytes_since_flush: 0,
        })
    }

    pub fn segment_path(dir: &Path, index: u32) -> PathBuf {
        dir.join(format!("seg-{index:03}.wav"))
    }

    fn open_next_segment(&mut self) -> io::Result<()> {
        let path = Self::segment_path(&self.dir, self.segment_index);
        self.segment_index = self.segment_index.saturating_add(1);
        let file = File::create(path)?;
        let mut writer = BufWriter::new(file);
        writer.write_all(&encode_wav_header(0))?;
        writer.flush()?;
        self.current = Some(ActiveSegment {
            writer,
            data_bytes: 0,
        });
        self.bytes_since_flush = 0;
        Ok(())
    }

    fn close_active_segment(&mut self) -> io::Result<()> {
        let Some(mut active) = self.current.take() else {
            return Ok(());
        };
        active.writer.flush()?;
        let data_bytes = u32::try_from(active.data_bytes).unwrap_or(u32::MAX - 36);
        let riff_size = data_bytes.saturating_add(36);
        let file = active.writer.get_mut();
        file.seek(SeekFrom::Start(4))?;
        file.write_all(&riff_size.to_le_bytes())?;
        file.seek(SeekFrom::Start(40))?;
        file.write_all(&data_bytes.to_le_bytes())?;
        file.flush()?;
        Ok(())
    }

    /// Writes `pcm` bytes across one or more segments, rolling over on sample boundaries.
    pub fn write_pcm(&mut self, mut pcm: &[u8]) -> io::Result<()> {
        if pcm.is_empty() {
            return Ok(());
        }
        while !pcm.is_empty() {
            if self.current.is_none() {
                self.open_next_segment()?;
            }
            let remaining_cap = {
                let active = self.current.as_ref().expect("segment opened above");
                self.max_segment_bytes.saturating_sub(active.data_bytes)
            };
            if remaining_cap == 0 {
                self.close_active_segment()?;
                continue;
            }
            let take = (pcm.len() as u64).min(remaining_cap) as usize;
            let (head, tail) = pcm.split_at(take);
            {
                let active = self.current.as_mut().expect("segment opened above");
                active.writer.write_all(head)?;
                active.data_bytes += head.len() as u64;
            }
            self.bytes_since_flush += head.len() as u64;
            pcm = tail;

            let hit_limit = self
                .current
                .as_ref()
                .is_some_and(|active| active.data_bytes >= self.max_segment_bytes);
            if hit_limit {
                self.close_active_segment()?;
            } else if self.bytes_since_flush >= SEGMENT_FLUSH_INTERVAL_BYTES {
                if let Some(active) = self.current.as_mut() {
                    active.writer.flush()?;
                }
                self.bytes_since_flush = 0;
            }
        }
        Ok(())
    }

    pub fn finish(&mut self) -> io::Result<()> {
        self.close_active_segment()
    }
}

impl Drop for WavSegmentWriter {
    fn drop(&mut self) {
        let _ = self.close_active_segment();
    }
}

#[cfg(target_os = "macos")]
static SIGNAL_STOP: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
extern "C" fn handle_stop_signal(_sig: libc::c_int) {
    SIGNAL_STOP.store(true, Ordering::Release);
}

#[cfg(target_os = "macos")]
fn install_signal_handlers() {
    SIGNAL_STOP.store(false, Ordering::Release);
    unsafe {
        let handler = handle_stop_signal as *const () as libc::sighandler_t;
        libc::signal(libc::SIGTERM, handler);
        libc::signal(libc::SIGINT, handler);
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn signal_stop_requested() -> bool {
    SIGNAL_STOP.load(Ordering::Acquire)
}

/// Watches `stdin` on a background thread and triggers `stop` on `'q'` / `'Q'` or EOF.
#[cfg(target_os = "macos")]
fn spawn_stdin_stop_watcher(stop: Arc<AtomicBool>) {
    let _ = std::thread::Builder::new()
        .name("audio-capture-stdin".to_owned())
        .spawn(move || {
            let mut stdin = io::stdin();
            let mut buf = [0u8; 64];
            loop {
                match stdin.read(&mut buf) {
                    Ok(0) => {
                        stop.store(true, Ordering::Release);
                        break;
                    }
                    Ok(n) => {
                        if buf[..n].iter().any(|&b| b == b'q' || b == b'Q') {
                            stop.store(true, Ordering::Release);
                            break;
                        }
                    }
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => {
                        stop.store(true, Ordering::Release);
                        break;
                    }
                }
            }
        });
}

/// Entrypoint for `clankerd audio-devices`.
pub fn run_devices_cli() -> i32 {
    #[cfg(target_os = "macos")]
    {
        match crate::audio_capture_macos::list_input_devices() {
            Ok(report) => match serde_json::to_string(&report) {
                Ok(json) => {
                    println!("{json}");
                    0
                }
                Err(err) => {
                    eprintln!("audio-devices: failed to serialize device list: {err}");
                    1
                }
            },
            Err(err) => {
                eprintln!("audio-devices: {err}");
                1
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        eprintln!("audio-devices: native audio capture is only implemented on macOS");
        1
    }
}

/// Entrypoint for `clankerd audio-capture [...]`.
pub fn run_capture_cli(args: &[String]) -> i32 {
    let parsed = match parse_capture_args(args) {
        Ok(parsed) => parsed,
        Err(err) => {
            eprintln!("audio-capture: {err}");
            return 2;
        }
    };

    #[cfg(target_os = "macos")]
    {
        install_signal_handlers();
        let stop = Arc::new(AtomicBool::new(false));
        spawn_stdin_stop_watcher(Arc::clone(&stop));

        let mut segment_writer = match parsed.dir {
            Some(dir) => match WavSegmentWriter::new(dir, parsed.segment_seconds) {
                Ok(writer) => Some(writer),
                Err(err) => {
                    eprintln!("audio-capture: failed to prepare output folder: {err}");
                    return 1;
                }
            },
            None => None,
        };

        let mut stdout = io::stdout();
        let capture_result = crate::audio_capture_macos::run_capture(
            parsed.device.as_deref(),
            Arc::clone(&stop),
            |pcm| {
                if let Some(writer) = segment_writer.as_mut() {
                    writer
                        .write_pcm(pcm)
                        .map_err(|err| format!("failed to write WAV segment: {err}"))?;
                }
                if let Err(err) = stdout.write_all(pcm).and_then(|()| stdout.flush()) {
                    if err.kind() == io::ErrorKind::BrokenPipe {
                        stop.store(true, Ordering::Release);
                        return Ok(());
                    }
                    return Err(format!("failed to stream PCM to stdout: {err}"));
                }
                Ok(())
            },
        );

        let finish_result = segment_writer
            .as_mut()
            .map_or(Ok(()), WavSegmentWriter::finish);

        match (capture_result, finish_result) {
            (Ok(()), Ok(())) => 0,
            (Err(err), _) => {
                eprintln!("{err}");
                1
            }
            (Ok(()), Err(err)) => {
                eprintln!("audio-capture: failed to finalize WAV file: {err}");
                1
            }
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = parsed;
        eprintln!("audio-capture: native audio capture is only implemented on macOS");
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_test_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "clanker-audio-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn encodes_valid_16khz_mono_s16le_wav_header() {
        let header = encode_wav_header(3200);
        assert_eq!(&header[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(header[4..8].try_into().unwrap()), 3236);
        assert_eq!(&header[8..12], b"WAVE");
        assert_eq!(&header[12..16], b"fmt ");
        assert_eq!(u32::from_le_bytes(header[16..20].try_into().unwrap()), 16);
        assert_eq!(u16::from_le_bytes(header[20..22].try_into().unwrap()), 1);
        assert_eq!(u16::from_le_bytes(header[22..24].try_into().unwrap()), 1);
        assert_eq!(
            u32::from_le_bytes(header[24..28].try_into().unwrap()),
            16_000
        );
        assert_eq!(
            u32::from_le_bytes(header[28..32].try_into().unwrap()),
            32_000
        );
        assert_eq!(u16::from_le_bytes(header[32..34].try_into().unwrap()), 2);
        assert_eq!(u16::from_le_bytes(header[34..36].try_into().unwrap()), 16);
        assert_eq!(&header[36..40], b"data");
        assert_eq!(u32::from_le_bytes(header[40..44].try_into().unwrap()), 3200);
    }

    #[test]
    fn segment_writer_rolls_over_and_patches_headers() {
        let dir = temp_test_dir("rollover");
        // 1 second per segment = 32,000 bytes
        let mut writer = WavSegmentWriter::new(dir.clone(), 1).unwrap();
        // Write 70,000 bytes across 3 segments: 32,000 + 32,000 + 6,000
        let chunk = vec![0x34u8; 7_000];
        for _ in 0..10 {
            writer.write_pcm(&chunk).unwrap();
        }
        writer.finish().unwrap();

        let seg0 = fs::read(dir.join("seg-000.wav")).unwrap();
        let seg1 = fs::read(dir.join("seg-001.wav")).unwrap();
        let seg2 = fs::read(dir.join("seg-002.wav")).unwrap();
        assert!(!dir.join("seg-003.wav").exists());

        for (bytes, expected_data) in [(&seg0, 32_000u32), (&seg1, 32_000u32), (&seg2, 6_000u32)] {
            assert_eq!(bytes.len(), WAV_HEADER_BYTES + expected_data as usize);
            assert_eq!(&bytes[0..4], b"RIFF");
            assert_eq!(
                u32::from_le_bytes(bytes[4..8].try_into().unwrap()),
                expected_data + 36
            );
            assert_eq!(
                u32::from_le_bytes(bytes[40..44].try_into().unwrap()),
                expected_data
            );
            assert!(bytes[WAV_HEADER_BYTES..].iter().all(|&b| b == 0x34));
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn segment_writer_creates_no_file_when_empty() {
        let dir = temp_test_dir("empty");
        let mut writer = WavSegmentWriter::new(dir.clone(), 300).unwrap();
        writer.write_pcm(&[]).unwrap();
        writer.finish().unwrap();
        assert!(!dir.join("seg-000.wav").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_capture_cli_flags() {
        let rec = parse_capture_args(&[
            "--dir".into(),
            "/tmp/rec".into(),
            "--segment-seconds".into(),
            "120".into(),
            "--device".into(),
            "BuiltInMicrophoneDevice".into(),
        ])
        .unwrap();
        assert_eq!(rec.dir, Some(PathBuf::from("/tmp/rec")));
        assert_eq!(rec.segment_seconds, 120);
        assert_eq!(rec.device.as_deref(), Some("BuiltInMicrophoneDevice"));
        assert!(!rec.monitor);

        let mon =
            parse_capture_args(&["--monitor".into(), "--device".into(), "default".into()]).unwrap();
        assert!(mon.monitor);
        assert!(mon.dir.is_none());
        assert!(mon.device.is_none());

        assert!(parse_capture_args(&[]).is_err());
        assert!(
            parse_capture_args(&["--monitor".into(), "--dir".into(), "/tmp/x".into()]).is_err()
        );
        assert!(parse_capture_args(&[
            "--dir".into(),
            "/tmp/x".into(),
            "--segment-seconds".into(),
            "0".into()
        ])
        .is_err());
    }
}
