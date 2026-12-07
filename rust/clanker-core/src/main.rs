use std::io::{self, BufReader};

use clanker_protocol::{Envelope, Handshake, NdjsonReader, NdjsonWriter, RpcError};
use serde_json::json;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        let hs = Handshake::v04_default(env!("CARGO_PKG_VERSION"));
        match serde_json::to_string(&hs) {
            Ok(line) => {
                println!("{line}");
                return;
            }
            Err(err) => {
                eprintln!("failed to serialize handshake: {err}");
                std::process::exit(1);
            }
        }
    }

    // Minimal Phase 1 stdio loop (full multiplexer lands in Phase 3):
    // exits cleanly on stdin EOF or `shutdown` command.
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = NdjsonReader::new(BufReader::new(stdin.lock()));
    let mut writer = NdjsonWriter::new(stdout.lock());

    loop {
        match reader.read_frame::<Envelope>() {
            Ok(Some(Envelope::Cmd {
                id,
                command: clanker_protocol::Command::Shutdown { .. },
                ..
            })) => {
                if let Some(req_id) = id {
                    let _ = writer.write_frame(&Envelope::ok_res(req_id, json!({ "ok": true })));
                }
                break;
            }
            Ok(Some(Envelope::Cmd {
                id: Some(req_id), ..
            })) => {
                let _ = writer.write_frame(&Envelope::err_res(
                    req_id,
                    RpcError::new("NOT_IMPLEMENTED", "multiplexer is implemented in Phase 3"),
                ));
            }
            Ok(Some(_)) => {}
            Ok(None) => break,
            Err(err) => {
                eprintln!("clanker-core framing error: {err}");
                break;
            }
        }
    }
}
