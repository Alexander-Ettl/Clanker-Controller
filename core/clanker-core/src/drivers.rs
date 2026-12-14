//! Provider driver registry mapping provider IDs to `Box<dyn ProviderDriver>` factories.
//!
//! Concrete driver types are registered here and never referenced inside `multiplexer.rs`,
//! keeping the sidecar event loop completely provider-neutral and ready for v0.5 ACP drivers.

use std::collections::BTreeMap;

use clanker_stream::claude::ClaudeDriver;
use clanker_stream::copilot::CopilotDriver;
use clanker_stream::gemini::GeminiDriver;
use clanker_stream::grok::GrokDriver;
use clanker_stream::{AcpDriver, ProviderDriver};

use crate::codex_server::CodexAppServerDriver;

pub type DriverFactory = Box<dyn Fn() -> Box<dyn ProviderDriver> + Send + Sync>;

/// Registry of provider factories keyed by provider ID (`"claude"`, `"codex"`, `"copilot"`, `"gemini"`, `"grok"`).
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
    /// Supports dynamic custom ACP agents prefixed with `"acp:"` (e.g. `"acp:opencode"`).
    pub fn create(&self, id: &str) -> Option<Box<dyn ProviderDriver>> {
        if let Some(factory) = self.factories.get(id) {
            return Some(factory());
        }
        if id.starts_with("acp:") && id.len() > 4 {
            return Some(Box::new(AcpDriver::new(id.to_owned())));
        }
        None
    }

    /// Lists registered provider IDs in deterministic sorted order.
    pub fn provider_ids(&self) -> Vec<String> {
        self.factories.keys().cloned().collect()
    }

    /// Returns the default registry containing the built-in CLI providers and ACP driver.
    pub fn default_v04() -> Self {
        let mut reg = Self::new();
        reg.register("claude", || Box::new(ClaudeDriver::new()));
        reg.register("codex", || Box::new(CodexAppServerDriver::default()));
        reg.register("copilot", || Box::new(CopilotDriver::new()));
        reg.register("gemini", || Box::new(GeminiDriver::new()));
        reg.register("grok", || Box::new(GrokDriver::new()));
        reg.register("acp", || Box::new(AcpDriver::default()));
        reg
    }
}

#[cfg(test)]
mod tests {
    use super::DriverRegistry;

    #[test]
    fn resolves_builtin_and_dynamic_acp_drivers() {
        let reg = DriverRegistry::default_v04();
        let grok = reg.create("grok").expect("built-in grok driver");
        assert_eq!(grok.id(), "grok");
        let acp = reg.create("acp").expect("built-in acp driver");
        assert_eq!(acp.id(), "acp");
        let custom = reg.create("acp:opencode").expect("dynamic acp driver");
        assert_eq!(custom.id(), "acp:opencode");
        assert!(reg.create("acp:").is_none());
        assert!(reg.create("unknown-agent").is_none());
    }
}
