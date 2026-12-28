//! Shutdown paths: `shutdown` command, parent death, idle timer, signals — and
//! proof that child CLIs never outlive the daemon.

mod common;

use std::time::{Duration, Instant};

use common::{cmd, spawn, spawn_dummy_parent};
use serde_json::json;

const EXIT_TIMEOUT: Duration = Duration::from_secs(20);

/// The idle clock runs from the start, so a test that connects first needs time for that: a busy Mac took over 300 ms.
const IDLE_AFTER_CONNECT_MS: &str = "2000";
const PAST_IDLE: Duration = Duration::from_millis(3000);

#[test]
fn shutdown_command_acks_and_exits_cleanly() {
    let mut daemon = spawn(&[]);
    let mut client = daemon.authed();
    let res = client.request(&cmd("bye", json!({ "type": "shutdown" })));
    assert_eq!(res["ok"], true, "{res}");
    assert_eq!(res["result"], json!({ "ok": true }));
    assert!(client.expect_closed().is_empty());
    let stderr = daemon.expect_clean_exit(EXIT_TIMEOUT);
    assert!(stderr.contains("shutdown_command"), "{stderr}");
    #[cfg(unix)]
    assert!(
        !std::path::Path::new(&daemon.endpoint).exists(),
        "socket file should be removed"
    );
}

#[test]
fn parent_death_triggers_shutdown() {
    let mut parent = spawn_dummy_parent();
    let pid = parent.id().to_string();
    let mut daemon = spawn(&["--parent-pid", &pid, "--idle-timeout-ms", "0"]);
    let _client = daemon.authed();

    std::thread::sleep(Duration::from_millis(300));
    assert!(daemon.is_running(), "daemon exited while parent alive");

    parent.kill().unwrap();
    parent.wait().unwrap();
    let started = Instant::now();
    let stderr = daemon.expect_clean_exit(EXIT_TIMEOUT);
    assert!(stderr.contains("parent_exited"), "{stderr}");
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "took {:?}",
        started.elapsed()
    );
}

#[test]
fn already_dead_parent_shuts_down_immediately() {
    let mut parent = spawn_dummy_parent();
    let pid = parent.id().to_string();
    parent.kill().unwrap();
    parent.wait().unwrap();
    let mut daemon = spawn(&["--parent-pid", &pid]);
    let stderr = daemon.expect_clean_exit(EXIT_TIMEOUT);
    assert!(stderr.contains("parent_exited"), "{stderr}");
}

#[test]
fn idle_timeout_shuts_down_without_clients() {
    let mut daemon = spawn(&["--idle-timeout-ms", "300"]);
    let stderr = daemon.expect_clean_exit(EXIT_TIMEOUT);
    assert!(stderr.contains("idle_timeout"), "{stderr}");
}

#[test]
fn idle_timer_pauses_while_a_client_is_connected() {
    let mut daemon = spawn(&["--idle-timeout-ms", IDLE_AFTER_CONNECT_MS]);
    let mut client = daemon.authed();
    std::thread::sleep(PAST_IDLE);
    assert!(
        daemon.is_running(),
        "idle shutdown fired with a client attached"
    );
    assert_eq!(
        client.request(&cmd("still", json!({"type":"active_pids"})))["ok"],
        true
    );

    drop(client);
    let stderr = daemon.expect_clean_exit(EXIT_TIMEOUT);
    assert!(stderr.contains("idle_timeout"), "{stderr}");
}

#[test]
fn idle_timeout_disabled_with_zero() {
    let mut daemon = spawn(&["--idle-timeout-ms", "0"]);
    std::thread::sleep(Duration::from_millis(800));
    assert!(daemon.is_running());
    let mut client = daemon.authed();
    client.request(&cmd("bye", json!({"type":"shutdown"})));
    daemon.expect_clean_exit(EXIT_TIMEOUT);
}

#[cfg(unix)]
mod unix_only {
    use super::*;
    use common::{fake_cli, pid_alive, read_child_pid, start_fake_turn, wait_until};

    #[test]
    fn sigterm_shuts_down_cleanly_and_removes_socket() {
        let mut daemon = spawn(&[]);
        // SAFETY: sends SIGTERM to the daemon child we spawned.
        assert_eq!(
            unsafe { libc::kill(daemon.pid() as libc::pid_t, libc::SIGTERM) },
            0
        );
        let stderr = daemon.expect_clean_exit(EXIT_TIMEOUT);
        assert!(stderr.contains("signal"), "{stderr}");
        assert!(!std::path::Path::new(&daemon.endpoint).exists());
    }

    /// The window that starts the shared daemon holds the other end of its stderr. Once that window is closed, a log line
    /// has no reader; it used to panic, which aborts a release build and with it every chat of the other windows.
    #[test]
    fn logging_after_the_starting_window_closed_does_not_end_the_daemon() {
        let dir = common::temp_dir("clankerd-closed-pipe");
        let endpoint = common::endpoint_in(&dir);
        let mut child = common::start_raw(&common::Spawn::default(), &endpoint);
        let mut ready = String::new();
        std::io::BufRead::read_line(
            &mut std::io::BufReader::new(child.stdout.take().unwrap()),
            &mut ready,
        )
        .unwrap();
        drop(child.stderr.take());

        // SAFETY: sends SIGTERM to the daemon child we spawned; it logs why it shuts down.
        assert_eq!(
            unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGTERM) },
            0
        );
        let ended = wait_until(EXIT_TIMEOUT, || child.try_wait().unwrap().is_some());
        if !ended {
            let _ = child.kill();
        }
        let status = child.wait().unwrap();
        assert!(ended && status.success(), "{status}");
        assert!(!std::path::Path::new(&endpoint).exists());
    }

    #[test]
    fn parent_death_reaps_running_child_cli() {
        let mut parent = spawn_dummy_parent();
        let pid = parent.id().to_string();
        let mut daemon = spawn(&["--parent-pid", &pid]);
        let (script, pid_file, env_file) = fake_cli(&daemon.dir, 120);
        let mut client = daemon.authed();
        start_fake_turn(&mut client, &daemon.dir.clone(), &script);
        let child = read_child_pid(&pid_file);
        assert!(pid_alive(child));
        assert_eq!(
            std::fs::read_to_string(&env_file).unwrap(),
            "unset",
            "child CLI must not inherit CLANKERD_TOKEN"
        );

        parent.kill().unwrap();
        parent.wait().unwrap();
        daemon.expect_clean_exit(EXIT_TIMEOUT);
        assert!(
            wait_until(Duration::from_secs(5), || !pid_alive(child)),
            "child CLI {child} survived the daemon"
        );
    }

    #[test]
    fn shutdown_command_reaps_running_child_cli() {
        let mut daemon = spawn(&[]);
        let (script, pid_file, _) = fake_cli(&daemon.dir, 120);
        let mut client = daemon.authed();
        start_fake_turn(&mut client, &daemon.dir.clone(), &script);
        let child = read_child_pid(&pid_file);

        let pids = client.request(&cmd("pids", json!({"type":"active_pids"})));
        assert!(
            pids["result"]["pids"]
                .as_array()
                .is_some_and(|p| !p.is_empty()),
            "{pids}"
        );

        let res = client.request(&cmd("bye", json!({"type":"shutdown"})));
        assert_eq!(res["ok"], true);
        daemon.expect_clean_exit(EXIT_TIMEOUT);
        assert!(
            wait_until(Duration::from_secs(5), || !pid_alive(child)),
            "child CLI {child} survived shutdown"
        );
    }

    #[test]
    fn idle_timer_waits_for_running_child_cli() {
        let mut daemon = spawn(&["--idle-timeout-ms", IDLE_AFTER_CONNECT_MS]);
        let (script, pid_file, _) = fake_cli(&daemon.dir, 6);
        let mut client = daemon.authed();
        start_fake_turn(&mut client, &daemon.dir.clone(), &script);
        let child = read_child_pid(&pid_file);
        drop(client);

        std::thread::sleep(PAST_IDLE);
        assert!(pid_alive(child));
        assert!(
            daemon.is_running(),
            "idle shutdown fired while a child CLI ran"
        );

        let stderr = daemon.expect_clean_exit(EXIT_TIMEOUT);
        assert!(stderr.contains("idle_timeout"), "{stderr}");
    }

    #[test]
    fn refuses_to_take_over_a_live_socket_but_replaces_a_stale_one() {
        use common::{start_raw, Spawn};

        let daemon = spawn(&[]);
        let mut second = start_raw(&Spawn::default(), &daemon.endpoint);
        let status = second.wait().unwrap();
        assert!(!status.success(), "second daemon must refuse a live socket");
        let mut client = daemon.authed();
        assert_eq!(
            client.request(&cmd("q", json!({"type":"active_pids"})))["ok"],
            true
        );

        let dir = common::temp_dir("clankerd-stale");
        let path = dir.join("stale.sock");
        drop(std::os::unix::net::UnixListener::bind(&path).unwrap());
        assert!(path.exists());
        let mut replacement = common::spawn_with(Spawn {
            endpoint: Some(path.to_string_lossy().into_owned()),
            dir: Some(dir),
            ..Spawn::default()
        });
        let mut client = replacement.authed();
        client.request(&cmd("bye", json!({"type":"shutdown"})));
        replacement.expect_clean_exit(EXIT_TIMEOUT);
    }

    #[test]
    fn refuses_to_delete_a_non_socket_endpoint() {
        use common::{start_raw, Spawn};
        let dir = common::temp_dir("clankerd-notsock");
        let path = dir.join("regular-file");
        std::fs::write(&path, "keep me").unwrap();
        let mut child = start_raw(&Spawn::default(), &path.to_string_lossy());
        assert!(!child.wait().unwrap().success());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "keep me");
        let _ = std::fs::remove_dir_all(dir);
    }
}
