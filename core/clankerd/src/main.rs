use std::path::Path;
use std::process::ExitCode;

use clanker_core::{DriverRegistry, Multiplexer};
use clanker_protocol::Handshake;
use clankerd::auth::take_token_from_env;
use clankerd::config::{parse_args_with_shared_env, take_shared_from_env, Action, USAGE};
use clankerd::hub_home::HubHome;
use clankerd::{transport, AUTH_METHOD};

#[cfg(windows)]
mod media_viewer;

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
            if home.restoring().exists() {
                clanker_core::log_line!(
                    "clankerd: a copy was restored only in part. Run `clankerd hub restore <FOLDER>` again."
                );
                return ExitCode::FAILURE;
            }
            let own_file = std::env::current_exe();
            let started = home
                .create()
                .and_then(|()| home.config())
                .map_err(|e| e.to_string())
                .and_then(|config| {
                    clankerd::run(&config, &mut std::io::stdout()).map_err(|e| e.to_string())
                });
            match started {
                Ok(clankerd::ShutdownReason::Replaced) => {
                    // A service or a container is started again by whoever runs it, but only after a failure.
                    let own = std::process::id();
                    let service = std::env::var("SYSTEMD_EXEC_PID").ok();
                    if own == 1 || service.is_some_and(|pid| pid == own.to_string()) {
                        return ExitCode::from(75);
                    }
                    match own_file.and_then(|exe| home.spawn_program(&exe)) {
                        Ok(()) => ExitCode::SUCCESS,
                        Err(err) => {
                            clanker_core::log_line!(
                                "clankerd: the new version did not start: {err}"
                            );
                            ExitCode::FAILURE
                        }
                    }
                }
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
        Some("health") => match clankerd::link::ask(
            &home,
            clankerd::remote::METHOD_HUB_HEALTH,
            serde_json::json!({}),
            Some(std::time::Duration::from_secs(10)),
        ) {
            Ok(health) => {
                println!("{health}");
                if health["ok"] == true {
                    ExitCode::SUCCESS
                } else {
                    ExitCode::FAILURE
                }
            }
            Err(err) => {
                println!("{}", serde_json::json!({ "ok": false, "problems": [err] }));
                ExitCode::from(3)
            }
        },
        Some("web") => match web_page(&home, args.get(1).map(String::as_str)) {
            Ok(text) => {
                println!("{text}");
                ExitCode::SUCCESS
            }
            Err(err) => {
                eprintln!("clankerd: {err}");
                ExitCode::FAILURE
            }
        },
        Some(what @ ("backup" | "restore")) => {
            let Some(folder) = args.get(1) else {
                eprintln!("clankerd: which folder? `clankerd hub {what} <FOLDER>`");
                return ExitCode::from(2);
            };
            let folder = Path::new(folder);
            let running = home
                .read_state()
                .is_some_and(|state| clankerd::link::connect(&state).is_ok());
            let done = if what == "backup" {
                std::path::absolute(folder)
                    .map_err(|e| e.to_string())
                    .and_then(|to| {
                        if running {
                            // The hub knows what is going on right now, so it makes the copy itself.
                            let to = serde_json::json!({ "to": to.to_string_lossy() });
                            let method = clankerd::remote::METHOD_HUB_BACKUP;
                            return clankerd::link::ask(&home, method, to, None);
                        }
                        let code = clankerd::hub_code::HubCode::new(home.clone());
                        clankerd::hub_care::backup(&code, None, &to)
                    })
            } else if running {
                Err("Stop the hub first: clankerd hub stop".to_owned())
            } else {
                clankerd::hub_care::restore(&home, folder)
            };
            match done {
                Ok(list) => {
                    println!("{list}");
                    ExitCode::SUCCESS
                }
                Err(err) => {
                    eprintln!("clankerd: {err}");
                    ExitCode::FAILURE
                }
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
    #[cfg(windows)]
    if let [command, page] = args.as_slice() {
        if command == "media-viewer" {
            return match media_viewer::run(page) {
                Ok(()) => ExitCode::SUCCESS,
                Err(err) => {
                    eprintln!("clankerd media-viewer: {err}");
                    ExitCode::FAILURE
                }
            };
        }
    }
    if args.first().map(String::as_str) == Some("pull-file") {
        return match clankerd::project_files::pull(&args[1..]) {
            Ok(reply) => {
                println!("{reply}");
                ExitCode::SUCCESS
            }
            Err(error) => {
                eprintln!("{error}");
                ExitCode::FAILURE
            }
        };
    }
    if args.first().map(String::as_str) == Some("history") {
        return ExitCode::from(clanker_core::history::run_cli(&args[1..]) as u8);
    }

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

    if args.first().map(String::as_str) == Some("audio-devices") {
        return ExitCode::from(
            u8::try_from(clankerd::audio_capture::run_devices_cli()).unwrap_or(1),
        );
    }
    if args.first().map(String::as_str) == Some("audio-capture") {
        return ExitCode::from(
            u8::try_from(clankerd::audio_capture::run_capture_cli(&args[1..])).unwrap_or(1),
        );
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

/// The hub's page from a terminal on that computer, for one without an editor. `on` keeps the reach chosen
/// before; at first that is this computer only.
fn web_page(home: &clankerd::hub_home::HubHome, what: Option<&str>) -> Result<String, String> {
    use serde_json::json;
    let ask = |params| {
        clankerd::link::ask(
            home,
            clankerd::hub_web::METHOD_HUB_WEB,
            params,
            Some(std::time::Duration::from_secs(10)),
        )
    };
    match what {
        Some("off") => {
            ask(json!({ "action": "set", "enabled": false }))?;
            return Ok("The page is off.".into());
        }
        Some("on") => {
            clankerd::link::connect_or_start(home)?;
            ask(json!({ "action": "set", "enabled": true }))?;
        }
        None => {}
        Some(_) => return Err("`clankerd hub web`, with `on` or `off`".into()),
    }
    let state = ask(json!({ "action": "status" }))?;
    if state["enabled"] != true {
        return Err("the page is off; `clankerd hub web on` starts it".into());
    }
    if let Some(problem) = state["problem"].as_str() {
        return Err(problem.to_owned());
    }
    let invite = ask(json!({ "action": "invite", "role": "owner" }))?;
    let text = |value: &serde_json::Value| value.as_str().unwrap_or("").to_owned();
    Ok(format!(
        "Address  {}\nCode     {}  (once, for 10 minutes; it gives full control of the chats here)",
        text(&state["url"]),
        text(&invite["code"])
    ))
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
