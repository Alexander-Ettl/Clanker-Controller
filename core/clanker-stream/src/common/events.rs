use std::collections::BTreeMap;

use clanker_protocol::events::{
    ApprovalRequiredPayload, ToolEndPayload, ToolProgressPayload, ToolStartPayload,
    TurnCompletePayload,
};
use clanker_protocol::{
    AvailableCommand, ContextResetKind, ModeInfo, PlanEntry, QuestionItem, StopReason, StreamEvent,
    UsageDetail,
};

pub fn delta(agent: &str, text: impl Into<String>) -> StreamEvent {
    StreamEvent::Delta {
        text: text.into(),
        model: Some(agent.to_owned()),
        agent: Some(agent.to_owned()),
        agy_quota_error: None,
        extra: BTreeMap::new(),
    }
}

pub fn thought(agent: &str, text: impl Into<String>) -> StreamEvent {
    StreamEvent::Thought {
        text: text.into(),
        agent: Some(agent.to_owned()),
        extra: BTreeMap::new(),
    }
}

pub fn session(agent: &str, session_id: impl Into<String>) -> StreamEvent {
    StreamEvent::Session {
        session_id: session_id.into(),
        agent: Some(agent.to_owned()),
        slash_commands: None,
        claude_extensions: None,
        extra: BTreeMap::new(),
    }
}

pub fn tool_start(payload: ToolStartPayload) -> StreamEvent {
    StreamEvent::ToolStart(Box::new(payload))
}

pub fn tool_progress(payload: ToolProgressPayload) -> StreamEvent {
    StreamEvent::ToolProgress(Box::new(payload))
}

pub fn tool_end(payload: ToolEndPayload) -> StreamEvent {
    StreamEvent::ToolEnd(Box::new(payload))
}

pub fn approval_required(payload: ApprovalRequiredPayload) -> StreamEvent {
    StreamEvent::ApprovalRequired(Box::new(payload))
}

pub fn approval_cancelled(agent: &str, action_id: impl Into<String>) -> StreamEvent {
    StreamEvent::ApprovalCancelled {
        action_id: action_id.into(),
        agent: Some(agent.to_owned()),
        extra: BTreeMap::new(),
    }
}

pub fn question_required(
    agent: &str,
    action_id: impl Into<String>,
    questions: Vec<QuestionItem>,
    deferred: Option<bool>,
) -> StreamEvent {
    StreamEvent::QuestionRequired {
        action_id: action_id.into(),
        questions,
        deferred,
        agent: Some(agent.to_owned()),
        extra: BTreeMap::new(),
    }
}

pub fn usage(
    agent: &str,
    context_tokens: Option<u64>,
    context_window: Option<u64>,
    context_growth: Option<u64>,
) -> StreamEvent {
    StreamEvent::Usage {
        agent: Some(agent.to_owned()),
        context_tokens,
        context_window,
        context_growth,
        extra: BTreeMap::new(),
    }
}

pub fn token_usage(
    agent: &str,
    input_tokens: u64,
    output_tokens: u64,
    total_tokens: u64,
) -> StreamEvent {
    StreamEvent::TokenUsage {
        agent: Some(agent.to_owned()),
        input_tokens,
        output_tokens,
        total_tokens,
        extra: BTreeMap::new(),
    }
}

pub fn notice(agent: &str, text: impl Into<String>) -> StreamEvent {
    StreamEvent::Notice {
        text: text.into(),
        kind: None,
        detail: None,
        agent: Some(agent.to_owned()),
        extra: BTreeMap::new(),
    }
}

pub fn provider_notice(
    agent: &str,
    text: impl Into<String>,
    warning: Option<bool>,
    detail: Option<i64>,
) -> StreamEvent {
    provider_notice_with_kind(agent, text, None, warning, detail)
}

pub fn provider_notice_with_kind(
    agent: &str,
    text: impl Into<String>,
    kind: Option<String>,
    warning: Option<bool>,
    detail: Option<i64>,
) -> StreamEvent {
    StreamEvent::ProviderNotice {
        text: text.into(),
        kind,
        detail,
        warning,
        url: None,
        agent: Some(agent.to_owned()),
        extra: BTreeMap::new(),
    }
}

pub fn upstream_error(agent: &str, detail: impl Into<String>) -> StreamEvent {
    StreamEvent::UpstreamError {
        detail: detail.into(),
        kind: None,
        account: None,
        url: None,
        agent: Some(agent.to_owned()),
        extra: BTreeMap::new(),
    }
}

pub fn context_reset(
    agent: &str,
    kind: ContextResetKind,
    trigger: Option<String>,
    pre_tokens: Option<u64>,
) -> StreamEvent {
    StreamEvent::ContextReset {
        kind,
        agent: Some(agent.to_owned()),
        trigger,
        pre_tokens,
        extra: BTreeMap::new(),
    }
}

pub fn diagnostic(
    agent: &str,
    text: impl Into<String>,
    timestamp: impl Into<String>,
) -> StreamEvent {
    StreamEvent::Diagnostic {
        text: text.into(),
        timestamp: timestamp.into(),
        agent: Some(agent.to_owned()),
        extra: BTreeMap::new(),
    }
}

pub fn plan(agent: &str, entries: Vec<PlanEntry>) -> StreamEvent {
    StreamEvent::Plan {
        entries,
        agent: Some(agent.to_owned()),
        extra: BTreeMap::new(),
    }
}

pub fn mode_change(
    agent: &str,
    mode_id: impl Into<String>,
    available_modes: Option<Vec<ModeInfo>>,
) -> StreamEvent {
    StreamEvent::ModeChange {
        mode_id: mode_id.into(),
        available_modes,
        agent: Some(agent.to_owned()),
        extra: BTreeMap::new(),
    }
}

pub fn available_commands(agent: &str, commands: Vec<AvailableCommand>) -> StreamEvent {
    StreamEvent::AvailableCommands {
        commands,
        agent: Some(agent.to_owned()),
        extra: BTreeMap::new(),
    }
}

pub fn turn_complete(agent: &str) -> StreamEvent {
    StreamEvent::TurnComplete(Box::new(TurnCompletePayload {
        agent: Some(agent.to_owned()),
        ..Default::default()
    }))
}

pub fn turn_complete_interrupted(agent: &str, stop_reason: Option<StopReason>) -> StreamEvent {
    StreamEvent::TurnComplete(Box::new(TurnCompletePayload {
        agent: Some(agent.to_owned()),
        interrupted: Some(true),
        stop_reason,
        ..Default::default()
    }))
}

pub fn turn_complete_with_usage(
    agent: &str,
    total_tokens: u64,
    usage: UsageDetail,
    cost_usd: Option<f64>,
) -> StreamEvent {
    StreamEvent::TurnComplete(Box::new(TurnCompletePayload {
        agent: Some(agent.to_owned()),
        cost_usd,
        total_tokens: Some(total_tokens),
        usage: Some(usage),
        ..Default::default()
    }))
}
