//! Command-line parsing (no external arg-parser dependency).

use std::path::PathBuf;
use std::time::Duration;

use thiserror::Error;

use crate::auth::Token;
use crate::hub_home::HubHome;

pub const DEFAULT_IDLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
pub const DEFAULT_SHARED_IDLE_TIMEOUT: Duration = Duration::from_secs(15 * 60);
pub const DEFAULT_AUTH_TIMEOUT: Duration = Duration::from_secs(5);
pub const SHARED_ENV: &str = "CLANKERD_SHARED";
const MAX_AUTH_TIMEOUT_MS: u64 = 60_000;

pub const USAGE: &str = "\
Usage: clankerd [OPTIONS]

Options:
  --socket <ENDPOINT>       Unix socket path, or `\\\\.\\pipe\\<name>` on Windows
                            (default: $TMPDIR/clankerd-<uid>-<pid>.sock / \\\\.\\pipe\\clankerd-<pid>)
  --token-file <PATH>       Read the bearer token from PATH, or create PATH (0600) with a
                            fresh token if it does not exist. CLANKERD_TOKEN takes precedence.
  --parent-pid <PID>        Shut down (reaping all child CLIs) as soon as PID exits
                            (ignored in --shared mode)
  --idle-timeout-ms <MS>    Shut down after MS with no clients and no child CLIs
                            (default: 600000, or 900000 in --shared mode; 0 disables)
  --auth-timeout-ms <MS>    Close connections that do not authenticate within MS (default: 5000)
  --shared                  Run as a persistent per-user shared daemon (disables parent-PID
                            watchdog and persists discovery JSON to --state-file; also CLANKERD_SHARED=1)
  --state-file <PATH>       Path to the shared daemon discovery JSON file (0600 on Unix)

Commands:
  clankerd hub [run]        Run this computer as a hub other computers can work on, until stopped
  clankerd hub start        Start the hub in the background
  clankerd hub status       Say whether the hub is running
  clankerd hub stop         Stop the hub once its running turns are finished
  clankerd hub health       Say whether anything is wrong, with numbers; ends with 0 when all is well
  clankerd hub web          Address of the page and a code for one more browser; `on` and `off` switch it
  clankerd hub backup DIR   Copy chats and projects into an empty folder (no sign-ins, no keys)
  clankerd hub restore DIR  Set up an empty hub from such a copy
  clankerd hub autostart    Say whether it starts with this computer; `on` and `off` change that
  clankerd link             Used by other computers over SSH; joins them to the hub
  clankerd sign-in <TOOL>   Start the sign-in of claude, codex, copilot, grok or gh on this computer

  -V, --version             Print version JSON and exit
  -h, --help                Print this help";

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ConfigError {
    #[error("unknown argument `{0}`")]
    UnknownArgument(String),
    #[error("missing value for `{0}`")]
    MissingValue(&'static str),
    #[error("invalid value `{value}` for `{flag}`: {reason}")]
    InvalidValue {
        flag: &'static str,
        value: String,
        reason: &'static str,
    },
    #[error("`{0}` given more than once")]
    Duplicate(&'static str),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    Run(Config),
    Version,
    Help,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    /// Socket path / pipe name; `None` picks the per-process default.
    pub endpoint: Option<String>,
    /// Token supplied out of band (normally via `CLANKERD_TOKEN`). Wins over `token_file`.
    pub token: Option<Token>,
    pub token_file: Option<PathBuf>,
    pub parent_pid: Option<u32>,
    /// `None` disables idle shutdown.
    pub idle_timeout: Option<Duration>,
    pub auth_timeout: Duration,
    /// Shared per-user daemon mode (`--shared` / `CLANKERD_SHARED=1`).
    pub shared: bool,
    /// Discovery JSON file path written in shared mode (defaults to `state::default_shared_state_path()`).
    pub state_file: Option<PathBuf>,
    /// Set when this daemon is a hub: it stays up without an editor and works for other computers.
    pub hub: Option<HubHome>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            endpoint: None,
            token: None,
            token_file: None,
            parent_pid: None,
            idle_timeout: Some(DEFAULT_IDLE_TIMEOUT),
            auth_timeout: DEFAULT_AUTH_TIMEOUT,
            shared: false,
            state_file: None,
            hub: None,
        }
    }
}

/// Reads and removes `CLANKERD_SHARED` from the environment before any thread
/// or child CLI is spawned. Truthy values: `1`, `true`, `yes`, `on`.
pub fn take_shared_from_env() -> bool {
    let Some(raw) = std::env::var_os(SHARED_ENV) else {
        return false;
    };
    std::env::remove_var(SHARED_ENV);
    parse_env_bool(&raw.to_string_lossy())
}

fn parse_env_bool(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

/// Parses `clankerd` arguments (without the program name). Accepts both
/// `--flag value` and `--flag=value`.
pub fn parse_args<I>(args: I) -> Result<Action, ConfigError>
where
    I: IntoIterator,
    I::Item: Into<String>,
{
    parse_args_with_shared_env(args, false)
}

/// Parses `clankerd` arguments while applying `env_shared` (from `CLANKERD_SHARED`).
pub fn parse_args_with_shared_env<I>(args: I, env_shared: bool) -> Result<Action, ConfigError>
where
    I: IntoIterator,
    I::Item: Into<String>,
{
    let mut cfg = Config {
        shared: env_shared,
        ..Config::default()
    };
    let mut seen: Vec<&'static str> = Vec::new();
    let mut args = args.into_iter().map(Into::into);

    while let Some(arg) = args.next() {
        let (name, inline) = match arg.split_once('=') {
            Some((n, v)) if n.starts_with("--") => (n.to_owned(), Some(v.to_owned())),
            _ => (arg.clone(), None),
        };
        let flag: &'static str = match name.as_str() {
            "-V" | "--version" => return Ok(Action::Version),
            "-h" | "--help" => return Ok(Action::Help),
            "--socket" => "--socket",
            "--token-file" => "--token-file",
            "--parent-pid" => "--parent-pid",
            "--idle-timeout-ms" => "--idle-timeout-ms",
            "--auth-timeout-ms" => "--auth-timeout-ms",
            "--shared" => "--shared",
            "--state-file" => "--state-file",
            _ => return Err(ConfigError::UnknownArgument(arg)),
        };
        if seen.contains(&flag) {
            return Err(ConfigError::Duplicate(flag));
        }
        seen.push(flag);

        if flag == "--shared" {
            match inline {
                None => cfg.shared = true,
                Some(v) => match v.trim().to_ascii_lowercase().as_str() {
                    "1" | "true" | "yes" | "on" => cfg.shared = true,
                    "0" | "false" | "no" | "off" => cfg.shared = false,
                    _ => return Err(invalid(flag, v, "expected a boolean (true/false/1/0)")),
                },
            }
            continue;
        }

        let value = match inline.or_else(|| args.next()) {
            Some(v) if !v.is_empty() => v,
            _ => return Err(ConfigError::MissingValue(flag)),
        };

        match flag {
            "--socket" => cfg.endpoint = Some(value),
            "--token-file" => cfg.token_file = Some(PathBuf::from(value)),
            "--state-file" => cfg.state_file = Some(PathBuf::from(value)),
            "--parent-pid" => {
                let pid = parse_u64(flag, &value)?;
                if pid == 0 || pid > u64::from(u32::MAX) {
                    return Err(invalid(flag, value, "must be a positive process id"));
                }
                cfg.parent_pid = Some(pid as u32);
            }
            "--idle-timeout-ms" => {
                let ms = parse_u64(flag, &value)?;
                cfg.idle_timeout = (ms > 0).then(|| Duration::from_millis(ms));
            }
            "--auth-timeout-ms" => {
                let ms = parse_u64(flag, &value)?;
                if ms == 0 || ms > MAX_AUTH_TIMEOUT_MS {
                    return Err(invalid(flag, value, "must be between 1 and 60000"));
                }
                cfg.auth_timeout = Duration::from_millis(ms);
            }
            _ => unreachable!("flag list is matched above"),
        }
    }

    if cfg.shared && !seen.contains(&"--idle-timeout-ms") {
        cfg.idle_timeout = Some(DEFAULT_SHARED_IDLE_TIMEOUT);
    }

    Ok(Action::Run(cfg))
}

fn parse_u64(flag: &'static str, value: &str) -> Result<u64, ConfigError> {
    value
        .parse::<u64>()
        .map_err(|_| invalid(flag, value.to_owned(), "expected a non-negative integer"))
}

fn invalid(flag: &'static str, value: String, reason: &'static str) -> ConfigError {
    ConfigError::InvalidValue {
        flag,
        value,
        reason,
    }
}
