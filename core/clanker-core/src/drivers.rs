//! Provider driver registry mapping provider IDs to `Box<dyn ProviderDriver>` factories.
//!
//! Concrete driver types are registered here and never referenced inside `multiplexer.rs`,
//! keeping the sidecar event loop completely provider-neutral and ready for v0.5 ACP drivers.

use std::collections::BTreeMap;

use clanker_stream::claude::ClaudeDriver;
use clanker_stream::copilot::CopilotDriver;
use clanker_stream::gemini::GeminiDriver;
use clanker_stream::ProviderDriver;

use crate::codex_server::CodexAppServerDriver;

pub type DriverFactory = Box<dyn Fn() -> Box<dyn ProviderDriver> + Send + Sync>;

/// Registry of provider factories keyed by provider ID (`"claude"`, `"codex"`, `"copilot"`, `"gemini"`).
#[derive(Default)]
pub struct DriverRegistry {
    factories: BTreeMap<String, DriverFactory>,
}

impl DriverRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a provider driver factory under `id`.
    pub fn register<F>(&mut self, id: impl Into<String>, factory: F)
    where
        F: Fn() -> Box<dyn ProviderDriver> + Send + Sync + 'static,
    {
        self.factories.insert(id.into(), Box::new(factory));
    }

    /// Creates a new `ProviderDriver` instance for `id`, if registered.
    pub fn create(&self, id: &str) -> Option<Box<dyn ProviderDriver>> {
        self.factories.get(id).map(|f| f())
    }

    /// Lists registered provider IDs in deterministic sorted order.
    pub fn provider_ids(&self) -> Vec<String> {
        self.factories.keys().cloned().collect()
    }

    /// Returns the default v0.4 registry containing the four built-in CLI providers.
    pub fn default_v04() -> Self {
        let mut reg = Self::new();
        reg.register("claude", || Box::new(ClaudeDriver::new()));
        reg.register("codex", || Box::new(CodexAppServerDriver::default()));
        reg.register("copilot", || Box::new(CopilotDriver::new()));
        reg.register("gemini", || Box::new(GeminiDriver::new()));
        reg
    }
}
