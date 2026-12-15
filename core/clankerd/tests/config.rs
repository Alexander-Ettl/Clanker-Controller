//! Command-line parsing.

use std::path::PathBuf;
use std::time::Duration;

use clankerd::config::{DEFAULT_AUTH_TIMEOUT, DEFAULT_IDLE_TIMEOUT, DEFAULT_SHARED_IDLE_TIMEOUT};
use clankerd::{parse_args, parse_args_with_shared_env, Action, Config, ConfigError};

fn run(args: &[&str]) -> Config {
    match parse_args(args.iter().copied()) {
        Ok(Action::Run(cfg)) => cfg,
        other => panic!("expected Run, got {other:?}"),
    }
}

#[test]
fn defaults() {
    let cfg = run(&[]);
    assert_eq!(cfg.endpoint, None);
    assert_eq!(cfg.parent_pid, None);
    assert_eq!(cfg.idle_timeout, Some(DEFAULT_IDLE_TIMEOUT));
    assert_eq!(cfg.auth_timeout, DEFAULT_AUTH_TIMEOUT);
}

#[test]
fn parses_all_flags_in_both_forms() {
    let cfg = run(&[
        "--socket",
        "/tmp/x.sock",
        "--token-file=/tmp/t",
        "--parent-pid",
        "4242",
        "--idle-timeout-ms=1500",
        "--auth-timeout-ms",
        "250",
    ]);
    assert_eq!(cfg.endpoint.as_deref(), Some("/tmp/x.sock"));
    assert_eq!(cfg.token_file, Some(PathBuf::from("/tmp/t")));
    assert_eq!(cfg.parent_pid, Some(4242));
    assert_eq!(cfg.idle_timeout, Some(Duration::from_millis(1500)));
    assert_eq!(cfg.auth_timeout, Duration::from_millis(250));
}

#[test]
fn zero_idle_timeout_disables_the_timer() {
    assert_eq!(run(&["--idle-timeout-ms", "0"]).idle_timeout, None);
}

#[test]
fn version_and_help() {
    assert_eq!(parse_args(["--version"]), Ok(Action::Version));
    assert_eq!(parse_args(["-V"]), Ok(Action::Version));
    assert_eq!(parse_args(["-h"]), Ok(Action::Help));
}

#[test]
fn rejects_bad_input() {
    assert!(matches!(
        parse_args(["--nope"]),
        Err(ConfigError::UnknownArgument(_))
    ));
    assert_eq!(
        parse_args(["--socket"]),
        Err(ConfigError::MissingValue("--socket"))
    );
    assert_eq!(
        parse_args(["--socket="]),
        Err(ConfigError::MissingValue("--socket"))
    );
    assert!(matches!(
        parse_args(["--parent-pid", "0"]),
        Err(ConfigError::InvalidValue { .. })
    ));
    assert!(matches!(
        parse_args(["--parent-pid", "-3"]),
        Err(ConfigError::InvalidValue { .. })
    ));
    assert!(matches!(
        parse_args(["--parent-pid", "99999999999"]),
        Err(ConfigError::InvalidValue { .. })
    ));
    assert!(matches!(
        parse_args(["--auth-timeout-ms", "0"]),
        Err(ConfigError::InvalidValue { .. })
    ));
    assert!(matches!(
        parse_args(["--auth-timeout-ms", "70000"]),
        Err(ConfigError::InvalidValue { .. })
    ));
    assert_eq!(
        parse_args(["--socket", "a", "--socket", "b"]),
        Err(ConfigError::Duplicate("--socket"))
    );
    assert_eq!(
        parse_args(["--shared", "--shared"]),
        Err(ConfigError::Duplicate("--shared"))
    );
    assert_eq!(
        parse_args(["--state-file"]),
        Err(ConfigError::MissingValue("--state-file"))
    );
    assert!(matches!(
        parse_args(["--shared=maybe"]),
        Err(ConfigError::InvalidValue { .. })
    ));
}

#[test]
fn shared_flag_and_state_file_and_env_defaults() {
    assert_eq!(DEFAULT_SHARED_IDLE_TIMEOUT, Duration::from_secs(15 * 60));
    let cfg = run(&["--shared", "--state-file", "/tmp/clankerd-session.json"]);
    assert!(cfg.shared);
    assert_eq!(
        cfg.state_file,
        Some(PathBuf::from("/tmp/clankerd-session.json"))
    );
    assert_eq!(cfg.idle_timeout, Some(DEFAULT_SHARED_IDLE_TIMEOUT));

    // Explicit --idle-timeout-ms wins over shared default.
    let cfg_override = run(&["--shared", "--idle-timeout-ms", "2500"]);
    assert!(cfg_override.shared);
    assert_eq!(cfg_override.idle_timeout, Some(Duration::from_millis(2500)));

    // CLANKERD_SHARED=1 enables shared mode and default shared idle timeout.
    let Action::Run(cfg_env) = parse_args_with_shared_env(["--state-file=/tmp/s.json"], true)
        .expect("parse with shared env")
    else {
        panic!("expected Run");
    };
    assert!(cfg_env.shared);
    assert_eq!(cfg_env.state_file, Some(PathBuf::from("/tmp/s.json")));
    assert_eq!(cfg_env.idle_timeout, Some(DEFAULT_SHARED_IDLE_TIMEOUT));

    // Explicit --shared=false overrides env.
    let Action::Run(cfg_off) = parse_args_with_shared_env(["--shared=false"], true).unwrap() else {
        panic!("expected Run");
    };
    assert!(!cfg_off.shared);
    assert_eq!(cfg_off.idle_timeout, Some(DEFAULT_IDLE_TIMEOUT));
}
