use std::path::PathBuf;
use std::process::ExitCode;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use clanker_client::{
    connect_or_spawn_shared, default_shared_state_path, locate_daemon_binary, read_shared_state,
    ClankerdClient, DaemonHandle, SessionSummary, SharedDaemonOptions, SpawnOptions,
};
use clanker_desktop::session::DesktopSessionRuntime;
use clanker_desktop::state::DesktopAppState;

const USAGE: &str = "\
clanker-desktop — Native GPUI client for Clanker Controller

USAGE:
  clanker-desktop [OPTIONS]

OPTIONS:
  --shared               Connect to (or spawn) the shared per-user clankerd daemon
  --chat <id>            Attach to an existing or new chat session with replay
  --state-file <path>    Override the shared clankerd discovery state JSON path
  --list-sessions        Headless probe: list live/buffered sessions on shared clankerd
  --probe-daemon         Headless probe: verify live clankerd IPC (alias: --check-daemon)
  -h, --help             Print this help message";

#[derive(Debug, Default, PartialEq, Eq)]
struct CliOptions {
    shared: bool,
    chat_id: Option<String>,
    state_file: Option<PathBuf>,
    list_sessions: bool,
    probe_daemon: bool,
    help: bool,
}

fn parse_cli_args<I, S>(args: I) -> Result<CliOptions, String>
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    let mut opts = CliOptions::default();
    let mut iter = args.into_iter().map(Into::into);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--shared" => opts.shared = true,
            "--list-sessions" => opts.list_sessions = true,
            "--probe-daemon" | "--check-daemon" => opts.probe_daemon = true,
            "-h" | "--help" => opts.help = true,
            "--chat" => {
                let value = iter
                    .next()
                    .filter(|v| !v.trim().is_empty())
                    .ok_or_else(|| "--chat requires a non-empty <id>".to_owned())?;
                opts.chat_id = Some(value);
            }
            "--state-file" => {
                let value = iter
                    .next()
                    .filter(|v| !v.trim().is_empty())
                    .ok_or_else(|| "--state-file requires a <path>".to_owned())?;
                opts.state_file = Some(PathBuf::from(value));
            }
            other => {
                if let Some(val) = other.strip_prefix("--chat=") {
                    if val.trim().is_empty() {
                        return Err("--chat requires a non-empty <id>".to_owned());
                    }
                    opts.chat_id = Some(val.to_owned());
                } else if let Some(val) = other.strip_prefix("--state-file=") {
                    if val.trim().is_empty() {
                        return Err("--state-file requires a <path>".to_owned());
                    }
                    opts.state_file = Some(PathBuf::from(val));
                } else {
                    return Err(format!("unknown argument: {other}"));
                }
            }
        }
    }
    Ok(opts)
}

fn shared_daemon_options(opts: &CliOptions) -> SharedDaemonOptions {
    let cwd = std::env::current_dir().ok();
    let roots: Vec<&std::path::Path> = cwd.as_deref().into_iter().collect();
    SharedDaemonOptions {
        binary: locate_daemon_binary(&roots),
        state_file: opts.state_file.clone(),
        ..SharedDaemonOptions::default()
    }
}

fn run_isolated_daemon_probe() -> Result<(), String> {
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    let binary = locate_daemon_binary(&[cwd.as_path()]).ok_or_else(|| {
        "clankerd binary not found (build `cargo build --manifest-path core/Cargo.toml -p clankerd` or set CLANKERD_BIN)".to_owned()
    })?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let id = format!("clanker-desktop-smoke-{}-{nanos}", std::process::id());
    let dir = std::env::temp_dir().join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let endpoint = if cfg!(windows) {
        format!(r"\\.\pipe\{id}")
    } else {
        dir.join("d.sock").to_string_lossy().into_owned()
    };
    let token = format!("{:032x}{:032x}", nanos, u128::from(std::process::id()));
    let mut daemon = DaemonHandle::spawn(SpawnOptions {
        binary,
        socket: Some(endpoint),
        token,
        parent_pid: Some(std::process::id()),
        idle_timeout_ms: Some(0),
    })
    .map_err(|e| e.to_string())?;

    let mut client = daemon.connect().map_err(|e| e.to_string())?;
    let pids = client.active_pids().map_err(|e| e.to_string())?;
    println!(
        "clanker-desktop: connected to {} v{} (protocol v{}, active_pids={})",
        client.welcome().daemon,
        client.welcome().version,
        client.welcome().protocol_version,
        pids.pids.len()
    );
    client.shutdown_daemon().map_err(|e| e.to_string())?;
    let _ = daemon.wait_exit(Duration::from_secs(5));
    let _ = std::fs::remove_dir_all(&dir);
    Ok(())
}

fn run_shared_daemon_probe(opts: &CliOptions) -> Result<(), String> {
    let runtime =
        DesktopSessionRuntime::connect_shared(shared_daemon_options(opts), opts.chat_id.as_deref())
            .map_err(|e| e.to_string())?;
    let mut state = DesktopAppState::initial(
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .display()
            .to_string(),
    );
    runtime.drain_and_apply(&mut state);
    println!(
        "clanker-desktop: shared {} v{} (protocol v{}, pid={}, spawned={}, endpoint={}, sessions={})",
        runtime.welcome().daemon,
        runtime.welcome().version,
        runtime.welcome().protocol_version,
        runtime.welcome().pid,
        runtime.spawned_daemon(),
        runtime.endpoint(),
        state.chats.values().filter(|c| c.remote_session).count(),
    );
    Ok(())
}

fn print_sessions(endpoint: &str, sessions: &[SessionSummary]) {
    println!(
        "clanker-desktop: {} session(s) on {}",
        sessions.len(),
        endpoint
    );
    for s in sessions {
        let status = if s.active { "active" } else { "idle" };
        let agent = s.agent.as_deref().unwrap_or("-");
        let model = s.model.as_deref().unwrap_or("-");
        println!(
            "  - {} [{}] subscribers={} buffered={} pending_approvals={} agent={} model={}",
            s.chat_id, status, s.subscribers, s.buffered_events, s.pending_approvals, agent, model,
        );
    }
}

fn run_list_sessions(opts: &CliOptions) -> Result<(), String> {
    if opts.shared {
        let mut conn =
            connect_or_spawn_shared(shared_daemon_options(opts)).map_err(|e| e.to_string())?;
        let res = conn.client.list_sessions().map_err(|e| e.to_string())?;
        print_sessions(&conn.info.endpoint, &res.sessions);
        return Ok(());
    }

    let state_file = opts
        .state_file
        .clone()
        .unwrap_or_else(default_shared_state_path);
    let Some(info) = read_shared_state(&state_file).map_err(|e| e.to_string())? else {
        println!(
            "clanker-desktop: no active shared clankerd (state file not found: {})",
            state_file.display()
        );
        return Ok(());
    };

    let mut client =
        match ClankerdClient::connect_and_authenticate(&info.endpoint, &info.token, Duration::ZERO)
        {
            Ok(client) => client,
            Err(_) => {
                println!(
                "clanker-desktop: shared clankerd at {} is not reachable (stale state file: {})",
                info.endpoint,
                state_file.display()
            );
                return Ok(());
            }
        };
    let res = client.list_sessions().map_err(|e| e.to_string())?;
    print_sessions(&info.endpoint, &res.sessions);
    Ok(())
}

fn main() -> ExitCode {
    let opts = match parse_cli_args(std::env::args().skip(1)) {
        Ok(opts) => opts,
        Err(err) => {
            eprintln!("clanker-desktop: {err}\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };

    if opts.help {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }

    if opts.list_sessions {
        return match run_list_sessions(&opts) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("clanker-desktop --list-sessions failed: {err}");
                ExitCode::FAILURE
            }
        };
    }

    if opts.probe_daemon {
        let res = if opts.shared || opts.state_file.is_some() {
            run_shared_daemon_probe(&opts)
        } else {
            run_isolated_daemon_probe()
        };
        return match res {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("clanker-desktop --probe-daemon failed: {err}");
                ExitCode::FAILURE
            }
        };
    }

    let project_root = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .display()
        .to_string();
    let mut state = DesktopAppState::initial(project_root);

    let wants_shared = opts.shared || opts.chat_id.is_some() || opts.state_file.is_some();
    let runtime = if wants_shared {
        match DesktopSessionRuntime::connect_shared(
            shared_daemon_options(&opts),
            opts.chat_id.as_deref(),
        ) {
            Ok(rt) => {
                state.daemon_connected = true;
                state.daemon_endpoint = Some(rt.endpoint().to_owned());
                rt.drain_and_apply(&mut state);
                Some(rt)
            }
            Err(err) => {
                eprintln!("clanker-desktop: failed connecting to shared clankerd: {err}");
                return ExitCode::FAILURE;
            }
        }
    } else {
        None
    };

    #[cfg(feature = "gpui-ui")]
    {
        clanker_desktop::ui::launch_gpui(state, runtime);
        ExitCode::SUCCESS
    }

    #[cfg(not(feature = "gpui-ui"))]
    {
        if let Some(rt) = runtime {
            let active_items = state.active_chat().map_or(0, |c| c.items.len());
            let active_approvals = state.active_chat().map_or(0, |c| c.pending_approvals.len());
            println!(
                "clanker-desktop (headless): attached to shared clankerd {} (chat={}, items={}, pending_approvals={}, sessions={})",
                rt.endpoint(),
                state.active_chat_id,
                active_items,
                active_approvals,
                state.chats.len()
            );
            drop(rt);
        } else {
            println!(
                "clanker-desktop built in headless mode (no `gpui-ui` feature).\n\
                 Run `--probe-daemon` or `--list-sessions` to inspect clankerd IPC, pass `--shared [--chat <id>]` to attach headlessly, or rebuild with `--features gpui-ui` to launch the GPUI window."
            );
        }
        ExitCode::SUCCESS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_shared_chat_state_file_and_probe_flags() {
        let opts = parse_cli_args([
            "--shared",
            "--chat",
            "chat-42",
            "--state-file",
            "/tmp/clankerd.json",
            "--list-sessions",
        ])
        .unwrap();
        assert!(opts.shared);
        assert_eq!(opts.chat_id.as_deref(), Some("chat-42"));
        assert_eq!(opts.state_file, Some(PathBuf::from("/tmp/clankerd.json")));
        assert!(opts.list_sessions);
        assert!(!opts.probe_daemon);

        let probe = parse_cli_args(["--probe-daemon"]).unwrap();
        assert!(probe.probe_daemon);

        let compat = parse_cli_args(["--check-daemon"]).unwrap();
        assert!(compat.probe_daemon);

        let eq = parse_cli_args(["--chat=c9", "--state-file=/tmp/s.json"]).unwrap();
        assert_eq!(eq.chat_id.as_deref(), Some("c9"));
        assert_eq!(eq.state_file, Some(PathBuf::from("/tmp/s.json")));

        assert!(parse_cli_args(["--chat"]).is_err());
        assert!(parse_cli_args(["--bogus"]).is_err());
    }
}
