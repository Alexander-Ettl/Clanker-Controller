//! `clanker-core` sidecar library: provider-neutral stdio NDJSON multiplexer,
//! Codex `app-server` driver, and cross-platform process/kill-tree/warm-`agy` supervision.

/// Writes a line to stderr if anybody still reads it. `eprintln!` panics on a closed pipe, and in a release build that
/// aborts the process: the shared daemon outlives the editor window that holds the other end of its stderr.
#[macro_export]
macro_rules! log_line {
    ($($arg:tt)*) => {{
        let _ = ::std::io::Write::write_fmt(&mut ::std::io::stderr(), format_args!("{}\n", format_args!($($arg)*)));
    }};
}

pub mod chat_run;
pub mod chat_store;
pub mod code_transfer;
pub mod codex_server;
pub mod cost;
pub mod drivers;
pub mod external_sessions;
pub mod history;
pub mod modules;
pub mod multiplexer;
pub mod process;
pub mod projects;
pub mod redact;
pub mod routine_reducer;
pub mod scaffolding;
pub mod scheduler;
pub mod search;
pub mod usage_history;
pub mod workspace_fingerprint;

pub use clanker_stream::common::text::{is_limit_notice, parse_limit_reset, LimitReset};
pub use clanker_stream::{
    DriverAction, DriverError, DriverFinish, DriverTurnRequest, ProviderDriver,
};
pub use drivers::DriverRegistry;
pub use multiplexer::Multiplexer;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("driver error: {0}")]
    Driver(#[from] DriverError),
    #[error("protocol error: {0}")]
    Protocol(#[from] clanker_protocol::FramingError),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

/// The events a daemon makes itself, when no driver does.
pub use clanker_stream::common::events as stream_events;
