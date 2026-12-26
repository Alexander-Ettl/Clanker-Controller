use std::path::Path;
use std::process::ExitCode;

use clanker_core::{DriverRegistry, Multiplexer};
use clanker_protocol::Handshake;
use clankerd::auth::take_token_from_env;
use clankerd::config::{parse_args_with_shared_env, take_shared_from_env, Action, USAGE};
use clankerd::hub_home::HubHome;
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

/// `clankerd link` and `clankerd hub [run|start|status|stop|autostart]`.
fn run_hub_command(command: &str, args: &[String]) -> ExitCode {
    // SSH and services start without the shell profile. Done before any thread exists.
    std::env::set_var("PATH", clanker_core::process::locate::full_path());
    // Meant for the daemon an editor starts, never for a hub.
    let _ = take_token_from_env();
    let _ = take_shared_from_env();
    let home = HubHome::default_dir();
    if command == "link" {
        return clankerd::link::run(&home);
    }
    match args.first().map(String::as_str) {
        None | Some("run") => {
            // A service that finds the hub already started by a link has nothing to do.
            if home
                .read_state()
                .is_some_and(|state| clankerd::link::connect(&state).is_ok())
            {
                clanker_core::log_line!("clankerd: the hub is already running");
                return ExitCode::SUCCESS;
            }
            let started = home
                .create()
                .and_then(|()| home.config())
                .map_err(|e| e.to_string())
                .and_then(|config| {
                    clankerd::run(&config, &mut std::io::stdout()).map_err(|e| e.to_string())
                });
            match started {
                Ok(_) => ExitCode::SUCCESS,
                Err(err) => {
                    clanker_core::log_line!("clankerd: {err}");
                    ExitCode::FAILURE
                }
            }
        }
        // Comes back at once; the hub goes on by itself.
        Some("start") => match clankerd::link::connect_or_start(&home) {
            Ok(_) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("clankerd: {err}");
                ExitCode::FAILURE
            }
        },
        Some("status") => {
            let welcome = home
                .read_state()
                .and_then(|state| clankerd::link::connect(&state).ok())
                .map(|(_, _, welcome)| welcome);
            println!(
                "{}",
                serde_json::json!({
                    "running": welcome.is_some(),
                    "home": home.dir().to_string_lossy(),
                    "version": welcome.as_ref().and_then(|w| w.get("version")),
                    "activeTurns": welcome.as_ref().and_then(|w| w.get("activeSessions")),
                    "clients": welcome.as_ref().and_then(|w| w.get("clients")),
                })
            );
            if welcome.is_some() {
                ExitCode::SUCCESS
            } else {
                ExitCode::from(3)
            }
        }
        Some("autostart") => {
            let on = match args.get(1).map(String::as_str) {
                Some("on") => Some(true),
                Some("off") => Some(false),
                None | Some("status") => None,
                Some(other) => {
                    eprintln!("clankerd: `{other}` is not on, off or status");
                    return ExitCode::from(2);
                }
            };
            match clankerd::autostart::autostart(&home, on) {
                Ok(state) => {
                    println!("{}", serde_json::json!(state));
                    ExitCode::SUCCESS
                }
                Err(err) => {
                    eprintln!("clankerd: {}", err.message);
                    ExitCode::FAILURE
                }
            }
        }
        Some("stop") => match clankerd::link::drain(&home) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("clankerd: {err}");
                ExitCode::from(3)
            }
        },
        Some(other) => {
            eprintln!("clankerd: unknown hub command `{other}`\n\n{USAGE}");
            ExitCode::from(2)
        }
    }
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

    if args.first().map(String::as_str) == Some("sign-in") {
        let agent = args.get(1).map_or("", String::as_str);
        return ExitCode::from(u8::try_from(clankerd::sign_in::run(agent)).unwrap_or(1));
    }

    if let Some(command @ ("hub" | "link")) = args.first().map(String::as_str) {
        return run_hub_command(command, &args[1..]);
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
                    "web": clankerd::hub_web_http::PAGE_BUILT,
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
