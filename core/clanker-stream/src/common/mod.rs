//! Frozen shared helpers imported by Phase 2 parallel provider workers.
//!
//! Phase 2 workers (`claude`, `copilot`, `codex`, `gemini`) import from this
//! module without modifying it.

pub mod diff;
pub mod driver;
pub mod events;
pub mod line_buffer;
pub mod mcp;
pub mod text;
pub mod tools;
pub mod usage;
