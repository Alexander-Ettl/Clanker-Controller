//! GitHub Copilot CLI stream parser & `ProviderDriver` (implemented in Phase 2 · W1).

use crate::common::driver::{
    DriverAction, DriverError, DriverFinish, DriverTurnRequest, ProviderDriver,
};

#[derive(Debug, Default)]
pub struct CopilotDriver;

impl ProviderDriver for CopilotDriver {
    fn id(&self) -> &str {
        "copilot"
    }

    fn start_turn(&mut self, _req: &DriverTurnRequest) -> Result<Vec<DriverAction>, DriverError> {
        Err(DriverError::UnsupportedOperation(
            "CopilotDriver is a Phase 1 stub; implemented in Phase 2 W1",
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
