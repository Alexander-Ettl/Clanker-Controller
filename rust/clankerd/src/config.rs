//! Command-line parsing (no external arg-parser dependency).

use std::path::PathBuf;
use std::time::Duration;

use thiserror::Error;

use crate::auth::Token;

pub const DEFAULT_IDLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
pub const DEFAULT_AUTH_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_AUTH_TIMEOUT_MS: u64 = 60_000;

pub const USAGE: &str = "\
Usage: clankerd [OPTIONS]

Options:
  --socket <ENDPOINT>       Unix socket path, or `\\\\.\\pipe\\<name>` on Windows
                            (default: $TMPDIR/clankerd-<uid>-<pid>.sock / \\\\.\\pipe\\clankerd-<pid>)
  --token-file <PATH>       Read the bearer token from PATH, or create PATH (0600) with a
                            fresh token if it does not exist. CLANKERD_TOKEN takes precedence.
  --parent-pid <PID>        Shut down (reaping all child CLIs) as soon as PID exits
  --idle-timeout-ms <MS>    Shut down after MS with no clients and no child CLIs
                            (default: 600000; 0 disables)
  --auth-timeout-ms <MS>    Close connections that do not authenticate within MS (default: 5000)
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
        }
    }
}

/// Parses `clankerd` arguments (without the program name). Accepts both
/// `--flag value` and `--flag=value`.
pub fn parse_args<I>(args: I) -> Result<Action, ConfigError>
where
    I: IntoIterator,
    I::Item: Into<String>,
{
    let mut cfg = Config::default();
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
            _ => return Err(ConfigError::UnknownArgument(arg)),
        };
        if seen.contains(&flag) {
            return Err(ConfigError::Duplicate(flag));
        }
        seen.push(flag);
        let value = match inline.or_else(|| args.next()) {
            Some(v) if !v.is_empty() => v,
            _ => return Err(ConfigError::MissingValue(flag)),
        };

        match flag {
            "--socket" => cfg.endpoint = Some(value),
            "--token-file" => cfg.token_file = Some(PathBuf::from(value)),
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
