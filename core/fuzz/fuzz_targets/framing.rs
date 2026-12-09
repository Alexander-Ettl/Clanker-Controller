#![no_main]

use std::io::Cursor;

use clanker_protocol::{NdjsonFramer, NdjsonReader};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if data.is_empty() {
        return;
    }

    // Use first byte to vary max_line_bytes across small edge cases (0..=255)
    // and split stride to verify chunk-split equivalence and strict panic-freedom.
    let max_line_bytes = usize::from(data[0]).saturating_mul(2);
    let payload = &data[1..];
    let stride = (usize::from(data[0]) % 7) + 1;

    // 1. One-shot NdjsonFramer push + finish
    let mut oneshot = NdjsonFramer::new(max_line_bytes);
    let mut oneshot_lines: Vec<Result<String, ()>> = oneshot
        .push(payload)
        .into_iter()
        .map(|r| r.map_err(|_| ()))
        .collect();
    if let Some(tail) = oneshot.finish() {
        oneshot_lines.push(tail.map_err(|_| ()));
    }

    // 2. Chunked NdjsonFramer push + finish must agree with one-shot output
    let mut chunked = NdjsonFramer::new(max_line_bytes);
    let mut chunked_lines: Vec<Result<String, ()>> = Vec::new();
    for chunk in payload.chunks(stride) {
        chunked_lines.extend(chunked.push(chunk).into_iter().map(|r| r.map_err(|_| ())));
    }
    if let Some(tail) = chunked.finish() {
        chunked_lines.push(tail.map_err(|_| ()));
    }
    assert_eq!(oneshot_lines, chunked_lines);

    // 3. Streaming NdjsonReader over the same payload must never panic and
    //    must always terminate cleanly.
    let mut reader = NdjsonReader::with_max_bytes(Cursor::new(payload), max_line_bytes);
    for _ in 0..256 {
        match reader.read_line() {
            Ok(Some(line)) => assert!(line.len() <= max_line_bytes),
            Ok(None) | Err(_) => break,
        }
    }
});
