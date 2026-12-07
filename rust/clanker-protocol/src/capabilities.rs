use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const METHOD_AGY_TRAJECTORY_READ: &str = "agy_trajectory_read";

/// ACP v1 host-proxied filesystem and terminal RPC names reserved for v0.5.
pub const RESERVED_ACP_CAPABILITIES: &[&str] = &[
    "fs/read_text_file",
    "fs/write_text_file",
    "terminal/create",
    "terminal/output",
    "terminal/wait_for_exit",
    "terminal/kill",
    "terminal/release",
];

/// Generic named Host Capability RPC payload matching `rust/protocol/schema/capabilities.schema.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CapabilityRequest {
    pub method: String,
    pub params: Value,
}

impl CapabilityRequest {
    pub fn agy_trajectory_read(
        params: &AgyTrajectoryReadParams,
    ) -> Result<Self, serde_json::Error> {
        Ok(Self {
            method: METHOD_AGY_TRAJECTORY_READ.to_owned(),
            params: serde_json::to_value(params)?,
        })
    }

    pub fn is_reserved_v05(method: &str) -> bool {
        RESERVED_ACP_CAPABILITIES.contains(&method)
    }
}

/// Mode-discriminated parameters for `agy_trajectory_read`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum AgyTrajectoryReadParams {
    #[serde(rename_all = "camelCase")]
    Question {
        conversation_id: String,
        step_index: u64,
    },
    #[serde(rename_all = "camelCase")]
    Thoughts {
        conversation_id: String,
        after: i64,
        before: i64,
    },
    #[serde(rename_all = "camelCase")]
    Context { conversation_id: String },
    #[serde(rename_all = "camelCase")]
    CallUsage {
        conversation_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        after_idx: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    LatestIdx { conversation_id: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyQuestionResult {
    pub found: bool,
    pub questions: Option<Vec<Value>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyThought {
    pub idx: i64,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyThoughtsResult {
    pub thoughts: Vec<AgyThought>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyContext {
    pub tokens: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyContextResult {
    pub context: Option<AgyContext>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyLastCallUsage {
    pub fresh: u64,
    pub cached_input: u64,
    pub output: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyCallUsage {
    pub calls: u64,
    pub last_idx: i64,
    pub fresh: u64,
    pub cached_input: u64,
    pub output: u64,
    pub peak_prompt: u64,
    pub last_call: Option<AgyLastCallUsage>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyCallUsageResult {
    pub usage: Option<AgyCallUsage>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyLatestIdxResult {
    pub idx: i64,
}
