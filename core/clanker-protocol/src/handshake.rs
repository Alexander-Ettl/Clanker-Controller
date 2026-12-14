use serde::{Deserialize, Serialize};

use crate::capabilities::{METHOD_AGY_TRAJECTORY_READ, RESERVED_ACP_CAPABILITIES};
use crate::PROTOCOL_VERSION;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandshakeCapabilities {
    pub host_rpc: Vec<String>,
    pub reserved_host_rpc: Vec<String>,
    pub acp_events: bool,
    pub acp_client: bool,
}

/// JSON printed by `clanker-core --version` matching `rust/protocol/schema/handshake.schema.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handshake {
    pub name: String,
    pub version: String,
    pub protocol_version: u32,
    pub providers: Vec<String>,
    pub capabilities: HandshakeCapabilities,
}

impl Handshake {
    pub fn v04_default(version: impl Into<String>) -> Self {
        let mut host_rpc = vec![METHOD_AGY_TRAJECTORY_READ.to_owned()];
        host_rpc.extend(RESERVED_ACP_CAPABILITIES.iter().map(|s| (*s).to_owned()));
        Self {
            name: "clanker-core".to_owned(),
            version: version.into(),
            protocol_version: PROTOCOL_VERSION,
            providers: vec![
                "claude".to_owned(),
                "codex".to_owned(),
                "copilot".to_owned(),
                "gemini".to_owned(),
                "grok".to_owned(),
            ],
            capabilities: HandshakeCapabilities {
                host_rpc,
                reserved_host_rpc: RESERVED_ACP_CAPABILITIES
                    .iter()
                    .map(|s| (*s).to_owned())
                    .collect(),
                acp_events: true,
                acp_client: true,
            },
        }
    }
}
