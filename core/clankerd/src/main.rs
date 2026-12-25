use std::path::Path;
use std::process::ExitCode;

use clanker_core::{DriverRegistry, Multiplexer};
use clanker_protocol::Handshake;
use clankerd::auth::take_token_from_env;
use clankerd::config::{parse_args_with_shared_env, take_shared_from_env, Action, USAGE};
use clankerd::{transport, AUTH_METHOD};

/// Returns `true` when invoked as a multi-call `clanker-core` binary via `argv[0]`.
fn invoked_as_core(argv0: Option<&str>) -> bool {
    let Some(raw) = argv0 else {
        return false;
    };
    Path::new(raw)
        .file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(|stem| stem.eq_ignore_ascii_case("clanker-core"))
}

fn run_core_stdio(args: &[String]) -> ExitCode {
    // The packaged extension ships only `clankerd`, so the one-shot module commands are reachable here too.
    if args.first().map(String::as_str) == Some("modules") {
        return ExitCode::from(
            u8::try_from(clanker_core::modules::run_cli(&args[1..])).unwrap_or(1),
        );
    }
    if args.iter().any(|a| a == "--version" || a == "-V") {
        let hs = Handshake::v04_default(env!("CARGO_PKG_VERSION"));
        match serde_json::to_string(&hs) {
            Ok(line) => {
                println!("{line}");
                return ExitCode::SUCCESS;
            }
            Err(err) => {
                eprintln!("failed to serialize handshake: {err}");
                return ExitCode::FAILURE;
            }
        }
    }

    let registry = DriverRegistry::default_v04();
    Multiplexer::run_stdio(registry);
    ExitCode::SUCCESS
}

fn main() -> ExitCode {
    let mut raw_args = std::env::args();
    let argv0 = raw_args.next();
    let args: Vec<String> = raw_args.collect();

    // Multi-call entrypoint: `clankerd core [...]` or `argv[0]` ending in `clanker-core[.exe]`
    // dispatches directly to the stdio `clanker-core` sidecar without touching daemon env vars.
    if invoked_as_core(argv0.as_deref()) {
        return run_core_stdio(&args);
    }
    if args.first().map(String::as_str) == Some("core") {
        return run_core_stdio(&args[1..]);
    }
    // `clankerd dots run ...`: the Dots provider's runner (one chat turn), not the daemon.
    if args.first().map(String::as_str) == Some("dots") {
        return ExitCode::from(u8::try_from(clankerd::dots_cli::run(&args[1..])).unwrap_or(1));
    }

    let env_token = match take_token_from_env() {
        Ok(token) => token,
        Err(err) => {
            eprintln!("clankerd: CLANKERD_TOKEN: {err}");
            return ExitCode::from(2);
        }
    };
    let env_shared = take_shared_from_env();

    let mut config = match parse_args_with_shared_env(args, env_shared) {
        Ok(Action::Run(config)) => config,
        Ok(Action::Version) => {
            println!(
                "{}",
                serde_json::json!({
                    "name": "clankerd",
                    "version": env!("CARGO_PKG_VERSION"),
                    "protocolVersion": clanker_protocol::PROTOCOL_VERSION,
                    "transport": transport::TRANSPORT,
                    "authMethod": AUTH_METHOD,
                })
            );
            return ExitCode::SUCCESS;
        }
        Ok(Action::Help) => {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Err(err) => {
            eprintln!("clankerd: {err}\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    config.token = env_token;

    match clankerd::run(&config, &mut std::io::stdout()) {
        Ok(_) => ExitCode::SUCCESS,
        Err(err) => {
            clanker_core::log_line!("clankerd: {err}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::invoked_as_core;

    #[test]
    fn multi_call_detects_clanker_core_argv0() {
        assert!(invoked_as_core(Some("clanker-core")));
        assert!(invoked_as_core(Some("/usr/local/bin/clanker-core")));
        assert!(invoked_as_core(Some("C:/bin/clanker-core.exe")));
        assert!(invoked_as_core(Some("CLANKER-CORE.EXE")));
        assert!(!invoked_as_core(Some("clankerd")));
        assert!(!invoked_as_core(Some("/opt/bin/clankerd")));
        assert!(!invoked_as_core(None));
    }
}
