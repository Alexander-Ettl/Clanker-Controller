//! `clanker-core` sidecar library: Codex `app-server` driver and cross-platform
//! process/kill-tree/warm-`agy` supervision (implemented in Phase 2 · W2 & W3,
//! wired into `main.rs` multiplexer in Phase 3).

pub mod codex_server;
pub mod process;

pub use clanker_stream::{
    DriverAction, DriverError, DriverFinish, DriverTurnRequest, ProviderDriver,
};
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
