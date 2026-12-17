//! Shared stream-parsing helpers, the provider-neutral `ProviderDriver` trait,
//! and provider parser modules (`claude`, `copilot`, `codex`, `gemini`, `grok`, `acp`).

pub mod acp;
pub mod claude;
pub mod codex;
pub mod common;
pub mod copilot;
pub mod gemini;
pub mod grok;

pub use acp::AcpDriver;
pub use common::driver::{
    DriverAction, DriverError, DriverFinish, DriverTurnRequest, ProviderDriver, SpawnSpec,
};
pub use common::tools::{
    extract_present_markdown, is_present_tool, ToolSignalSniffer, ToolSignalSummary,
};
pub use grok::GrokDriver;
