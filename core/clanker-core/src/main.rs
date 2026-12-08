use clanker_core::{DriverRegistry, Multiplexer};
use clanker_protocol::Handshake;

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

    let registry = DriverRegistry::default_v04();
    Multiplexer::run_stdio(registry);
}
