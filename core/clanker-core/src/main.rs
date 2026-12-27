use std::path::Path;

use clanker_core::scaffolding::{
    audit_scaffolding, current_utc_ym, load_events_file, load_rules_file,
};
use clanker_core::workspace_fingerprint::fingerprint_workspace;
use clanker_core::{DriverRegistry, Multiplexer};
use clanker_protocol::Handshake;

fn flag_value(args: &[String], flag: &str) -> Option<String> {
    let prefix = format!("{flag}=");
    for (idx, arg) in args.iter().enumerate() {
        if arg == flag {
            return args.get(idx + 1).cloned();
        }
        if let Some(val) = arg.strip_prefix(&prefix) {
            return Some(val.to_string());
        }
    }
    None
}

fn run_workspace_fingerprint(args: &[String]) {
    let root =
        flag_value(args, "--root").or_else(|| args.iter().find(|a| !a.starts_with('-')).cloned());
    let Some(root) = root else {
        eprintln!("usage: clanker-core workspace-fingerprint --root <path>");
        std::process::exit(2);
    };
    let result = fingerprint_workspace(Path::new(&root));
    match serde_json::to_string(&result) {
        Ok(line) => println!("{line}"),
        Err(err) => {
            eprintln!("failed to serialize domain fingerprint: {err}");
            std::process::exit(1);
        }
    }
}

fn run_scaffolding_audit(args: &[String]) {
    let rules_path = flag_value(args, "--rules");
    let events_path = flag_value(args, "--events");
    let now_ym = flag_value(args, "--now-ym").unwrap_or_else(current_utc_ym);

    let rules = match rules_path {
        Some(path) => match load_rules_file(Path::new(&path)) {
            Ok(r) => r,
            Err(err) => {
                eprintln!("{err}");
                std::process::exit(2);
            }
        },
        None => Vec::new(),
    };
    let events = match events_path {
        Some(path) => match load_events_file(Path::new(&path)) {
            Ok(e) => e,
            Err(err) => {
                eprintln!("{err}");
                std::process::exit(2);
            }
        },
        None => Vec::new(),
    };

    let report = audit_scaffolding(&rules, &events, &now_ym);
    match serde_json::to_string(&report) {
        Ok(line) => println!("{line}"),
        Err(err) => {
            eprintln!("failed to serialize scaffolding audit report: {err}");
            std::process::exit(1);
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(cmd) = args.first().map(String::as_str) {
        match cmd {
            "history" => std::process::exit(clanker_core::history::run_cli(&args[1..])),
            "workspace-fingerprint" => {
                run_workspace_fingerprint(&args[1..]);
                return;
            }
            "scaffolding-audit" => {
                run_scaffolding_audit(&args[1..]);
                return;
            }
            "modules" => std::process::exit(clanker_core::modules::run_cli(&args[1..])),
            _ => {}
        }
    }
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
