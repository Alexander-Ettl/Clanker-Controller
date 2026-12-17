use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::capabilities::AcpClientCapabilities;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PermissionMode {
    #[serde(rename = "ask")]
    Ask,
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "fullAccess")]
    FullAccess,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StopMode {
    #[default]
    Interrupt,
    Cancel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SteerMode {
    #[default]
    Steer,
    SideQuestion,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalOutcome {
    Selected,
    Cancelled,
}

/// Answer value for one question in `respond_question`: either a single label or multiple labels.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum AnswerValue {
    Single(String),
    Multiple(Vec<String>),
}

impl AnswerValue {
    pub fn as_list(&self) -> Vec<String> {
        match self {
            Self::Single(s) => s
                .split(',')
                .map(str::trim)
                .filter(|part| !part.is_empty())
                .map(ToOwned::to_owned)
                .collect(),
            Self::Multiple(list) => list.clone(),
        }
    }
}

/// Payload for `start_turn` matching `rust/protocol/schema/commands.schema.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartTurnCommand {
    pub agent: String,
    pub prompt: String,
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub knowledge_dirs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fresh_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<PermissionMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interactive: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compact: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_compact: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keep_agy_warm: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agy_idle_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codex_idle_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_reactions: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codex_command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub codex_command_args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acp_command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub acp_command_args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acp_client_capabilities: Option<AcpClientCapabilities>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempt: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agy_home: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_roots: Option<Vec<String>>,
}

/// Payload for `respond_approval`. Supports ACP option IDs (`optionId` + `outcome`)
/// as well as legacy v0.4 `approved`/`always` booleans.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RespondApprovalCommand {
    pub action_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub option_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<ApprovalOutcome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub always: Option<bool>,
}

/// Normalized approval decision usable by both legacy providers (Claude/Codex) and ACP drivers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResolvedApproval {
    AllowOnce { option_id: Option<String> },
    AllowAlways { option_id: Option<String> },
    RejectOnce { option_id: Option<String> },
    RejectAlways { option_id: Option<String> },
    Cancelled,
}

impl RespondApprovalCommand {
    /// Enforces the `commands.schema.json` `anyOf` requirement (`optionId`, `outcome: cancelled`, or `approved`).
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.action_id.trim().is_empty() {
            return Err("actionId must not be empty");
        }
        let has_opt = self
            .option_id
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
        let is_cancelled = self.outcome == Some(ApprovalOutcome::Cancelled);
        if has_opt || is_cancelled || self.approved.is_some() {
            Ok(())
        } else {
            Err("respond_approval requires optionId, outcome: cancelled, or approved")
        }
    }

    /// Resolves either the ACP `optionId`/`outcome` form or the legacy `approved`/`always` form.
    pub fn resolve(&self) -> ResolvedApproval {
        if self.outcome == Some(ApprovalOutcome::Cancelled) {
            return ResolvedApproval::Cancelled;
        }
        if let Some(opt) = self.option_id.as_deref() {
            let norm = opt.trim().to_ascii_lowercase().replace('-', "_");
            return match norm.as_str() {
                "allow_always" | "accept_for_session" | "approved_for_session" => {
                    ResolvedApproval::AllowAlways {
                        option_id: Some(opt.to_owned()),
                    }
                }
                "reject_always" | "deny_always" => ResolvedApproval::RejectAlways {
                    option_id: Some(opt.to_owned()),
                },
                "reject_once" | "reject" | "deny" | "decline" => ResolvedApproval::RejectOnce {
                    option_id: Some(opt.to_owned()),
                },
                _ => ResolvedApproval::AllowOnce {
                    option_id: Some(opt.to_owned()),
                },
            };
        }
        match (self.approved.unwrap_or(false), self.always.unwrap_or(false)) {
            (true, true) => ResolvedApproval::AllowAlways { option_id: None },
            (true, false) => ResolvedApproval::AllowOnce { option_id: None },
            (false, true) => ResolvedApproval::RejectAlways { option_id: None },
            (false, false) => ResolvedApproval::RejectOnce { option_id: None },
        }
    }

    pub fn is_approved(&self) -> bool {
        matches!(
            self.resolve(),
            ResolvedApproval::AllowOnce { .. } | ResolvedApproval::AllowAlways { .. }
        )
    }

    pub fn is_always(&self) -> bool {
        matches!(
            self.resolve(),
            ResolvedApproval::AllowAlways { .. } | ResolvedApproval::RejectAlways { .. }
        )
    }
}

/// Host -> Core commands matching `rust/protocol/schema/commands.schema.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Command {
    StartTurn(Box<StartTurnCommand>),
    #[serde(rename_all = "camelCase")]
    StopTurn {
        #[serde(default)]
        mode: StopMode,
    },
    #[serde(rename_all = "camelCase")]
    BackgroundTask {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_use_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    SteerTurn {
        prompt: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<SteerMode>,
    },
    RespondApproval(RespondApprovalCommand),
    #[serde(rename_all = "camelCase")]
    RespondQuestion {
        action_id: String,
        answers: BTreeMap<String, AnswerValue>,
    },
    #[serde(rename_all = "camelCase")]
    ReleaseIdleWarm {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chat_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ActivePids {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chat_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    DisposeChat {
        chat_id: String,
    },
    #[serde(rename_all = "camelCase")]
    Shutdown {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseIdleWarmResult {
    pub closed: bool,
    pub released: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivePidsResult {
    pub pids: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisposeChatResult {
    pub disposed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShutdownResult {
    pub ok: bool,
}
