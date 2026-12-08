use std::path::PathBuf;
use std::process::ExitCode;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use clanker_client::{locate_daemon_binary, DaemonHandle, SpawnOptions};
use clanker_desktop::state::DesktopAppState;

fn run_daemon_smoke_check() -> Result<(), String> {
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

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--check-daemon") {
        return match run_daemon_smoke_check() {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("clanker-desktop --check-daemon failed: {err}");
                ExitCode::FAILURE
            }
        };
    }

    let project_root = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .display()
        .to_string();
    let state = DesktopAppState::initial(project_root);

    #[cfg(feature = "gpui-ui")]
    {
        clanker_desktop::ui::launch_gpui(state);
        return ExitCode::SUCCESS;
    }

    #[cfg(not(feature = "gpui-ui"))]
    {
        let _ = state;
        println!(
            "clanker-desktop built in headless mode (no `gpui-ui` feature).\n\
             Run `--check-daemon` to verify live clankerd IPC, or rebuild with `--features gpui-ui` to launch the GPUI window."
        );
        ExitCode::SUCCESS
    }
}
