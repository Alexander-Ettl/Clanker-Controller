use std::io::BufReader;

use clanker_protocol::{FramingError, NdjsonFramer, NdjsonReader};
use proptest::prelude::*;

#[derive(Debug, PartialEq, Eq)]
enum FrameEvent {
    Line(String),
    TooLarge,
    InvalidUtf8,
}

fn classify(res: Result<String, FramingError>) -> FrameEvent {
    match res {
        Ok(s) => FrameEvent::Line(s),
        Err(FramingError::LineTooLarge { .. }) => FrameEvent::TooLarge,
        Err(FramingError::InvalidUtf8(_)) => FrameEvent::InvalidUtf8,
        Err(other) => panic!("unexpected framing error: {other:?}"),
    }
}

/// Simple whole-input reference model for NdjsonFramer:
/// split on `\n`, strip at most one trailing `\r`, enforce `max_line_bytes` before UTF-8 decode.
fn reference_frame(input: &[u8], max_line_bytes: usize) -> Vec<FrameEvent> {
    let mut out = Vec::new();
    let mut start = 0usize;
    while start < input.len() {
        if let Some(rel) = input[start..].iter().position(|&b| b == b'\n') {
            let mut slice = &input[start..start + rel];
            if slice.last() == Some(&b'\r') {
                slice = &slice[..slice.len() - 1];
            }
            if slice.len() > max_line_bytes {
                out.push(FrameEvent::TooLarge);
            } else {
                match std::str::from_utf8(slice) {
                    Ok(s) => out.push(FrameEvent::Line(s.to_owned())),
                    Err(_) => out.push(FrameEvent::InvalidUtf8),
                }
            }
            start += rel + 1;
        } else {
            let mut slice = &input[start..];
            if slice.last() == Some(&b'\r') {
                slice = &slice[..slice.len() - 1];
            }
            if slice.len() > max_line_bytes {
                out.push(FrameEvent::TooLarge);
            } else if !input[start..].is_empty() {
                match std::str::from_utf8(slice) {
                    Ok(s) => out.push(FrameEvent::Line(s.to_owned())),
                    Err(_) => out.push(FrameEvent::InvalidUtf8),
                }
            }
            break;
        }
    }
    out
}

fn feed_chunked(input: &[u8], splits: &[usize], max_line_bytes: usize) -> Vec<FrameEvent> {
    let mut framer = NdjsonFramer::new(max_line_bytes);
    let mut out = Vec::new();
    let mut offset = 0usize;
    for &step in splits {
        if offset >= input.len() {
            break;
        }
        let take = step.max(1).min(input.len() - offset);
        for item in framer.push(&input[offset..offset + take]) {
            out.push(classify(item));
        }
        offset += take;
    }
    if offset < input.len() {
        for item in framer.push(&input[offset..]) {
            out.push(classify(item));
        }
    }
    if let Some(last) = framer.finish() {
        out.push(classify(last));
    }
    out
}

#[test]
fn reader_preserves_double_cr_and_usize_max_never_overflows() {
    let mut reader = NdjsonReader::with_max_bytes(BufReader::new(&b"abc\r\r\n"[..]), 16);
    assert_eq!(reader.read_line().unwrap().as_deref(), Some("abc\r"));
    assert_eq!(reader.read_line().unwrap(), None);

    let mut framer = NdjsonFramer::new(usize::MAX);
    assert_eq!(
        framer
            .push(b"abc\r\r\n")
            .into_iter()
            .map(|r| r.unwrap())
            .collect::<Vec<_>>(),
        vec!["abc\r".to_owned()]
    );
    assert!(framer.push(b"unterminated").is_empty());
    assert_eq!(framer.finish().unwrap().unwrap(), "unterminated");

    let mut max_reader = NdjsonReader::with_max_bytes(
        BufReader::with_capacity(2, &b"hello\r\nworld"[..]),
        usize::MAX,
    );
    assert_eq!(max_reader.read_line().unwrap().as_deref(), Some("hello"));
    assert_eq!(max_reader.read_line().unwrap().as_deref(), Some("world"));
    assert_eq!(max_reader.read_line().unwrap(), None);
}

proptest! {
    #[test]
    fn framer_matches_reference_across_arbitrary_splits(
        input in prop::collection::vec(
            prop_oneof![
                Just(b'\n'),
                Just(b'\r'),
                Just(b'a'),
                Just(0xC3u8),
                Just(0xA9u8),
                Just(0xFFu8),
                any::<u8>(),
            ],
            0..80
        ),
        splits in prop::collection::vec(1usize..12, 1..20),
        max_line_bytes in 0usize..24,
    ) {
        let expected = reference_frame(&input, max_line_bytes);
        let single = feed_chunked(&input, &[input.len().max(1)], max_line_bytes);
        let chunked = feed_chunked(&input, &splits, max_line_bytes);
        prop_assert_eq!(&single, &expected);
        prop_assert_eq!(&chunked, &expected);
    }

    #[test]
    fn reader_matches_framer_on_valid_non_blank_lines(
        lines in prop::collection::vec(
            "[a-zA-Z0-9\r]{1,12}",
            1..8
        ),
        crlf in prop::collection::vec(any::<bool>(), 1..8),
        buf_cap in 1usize..16,
        max_line_bytes in 1usize..20,
    ) {
        let mut wire = Vec::new();
        for (idx, line) in lines.iter().enumerate() {
            wire.extend_from_slice(line.as_bytes());
            if crlf[idx % crlf.len()] {
                wire.push(b'\r');
            }
            wire.push(b'\n');
        }

        let framer_events: Vec<FrameEvent> = feed_chunked(&wire, &[buf_cap], max_line_bytes)
            .into_iter()
            .filter(|ev| !matches!(ev, FrameEvent::Line(s) if s.trim().is_empty()))
            .collect();

        let mut reader = NdjsonReader::with_max_bytes(BufReader::with_capacity(buf_cap, &wire[..]), max_line_bytes);
        let mut reader_events = Vec::new();
        loop {
            match reader.read_line() {
                Ok(Some(s)) => reader_events.push(FrameEvent::Line(s)),
                Ok(None) => break,
                Err(e) => reader_events.push(classify(Err(e))),
            }
        }
        prop_assert_eq!(reader_events, framer_events);
    }
}
