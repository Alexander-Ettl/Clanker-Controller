#![no_main]

use std::io::Cursor;

use clanker_protocol::{Envelope, NdjsonReader, NdjsonWriter};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if let Ok(text) = std::str::from_utf8(data) {
        if let Ok(env) = serde_json::from_str::<Envelope>(text) {
            // Valid deserialized envelopes must always serialize cleanly through
            // NdjsonWriter and parse back identically via NdjsonReader.
            let mut buf = Vec::new();
            let mut writer = NdjsonWriter::new(&mut buf);
            if writer.write_frame(&env).is_ok() {
                let mut reader = NdjsonReader::new(Cursor::new(&buf));
                let reparsed: Envelope = reader
                    .read_frame()
                    .expect("written NDJSON frame must read cleanly")
                    .expect("written NDJSON frame must be present");
                assert_eq!(reparsed, env);
            }
        }
    }
});
