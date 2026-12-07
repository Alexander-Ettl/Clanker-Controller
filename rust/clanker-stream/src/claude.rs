//! Claude Code stream parser & `ProviderDriver` (implemented in Phase 2 · W1).

use crate::common::driver::{
    DriverAction, DriverError, DriverFinish, DriverTurnRequest, ProviderDriver,
};

#[derive(Debug, Default)]
pub struct ClaudeDriver;

impl ProviderDriver for ClaudeDriver {
    fn id(&self) -> &str {
        "claude"
    }

    fn start_turn(&mut self, _req: &DriverTurnRequest) -> Result<Vec<DriverAction>, DriverError> {
        Err(DriverError::UnsupportedOperation(
            "ClaudeDriver is a Phase 1 stub; implemented in Phase 2 W1",
        ))
    }

    fn feed_stdout(&mut self, _line: &str) -> Vec<DriverAction> {
        Vec::new()
    }

    fn feed_stderr(&mut self, _line: &str) -> Vec<DriverAction> {
        Vec::new()
    }

    fn cancel(&mut self, _interrupt: bool) -> Vec<DriverAction> {
        Vec::new()
    }

    fn finish(&mut self, _status: DriverFinish) -> Vec<DriverAction> {
        Vec::new()
    }
}
