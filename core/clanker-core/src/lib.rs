//! `clanker-core` sidecar library: provider-neutral stdio NDJSON multiplexer,
//! Codex `app-server` driver, and cross-platform process/kill-tree/warm-`agy` supervision.

pub mod chat_run;
pub mod chat_store;
pub mod codex_server;
pub mod cost;
pub mod drivers;
pub mod external_sessions;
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
