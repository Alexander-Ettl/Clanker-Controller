use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::commands::Command;
use crate::events::StreamEvent;
use crate::PROTOCOL_VERSION;

/// Error object returned in `kind: "res"` envelopes when `ok` is `false`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

impl RpcError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            data: None,
        }
    }

    pub fn method_not_implemented(method: &str) -> Self {
        Self::new(
            "METHOD_NOT_IMPLEMENTED",
            format!("{method} is not implemented in protocol v{PROTOCOL_VERSION}"),
        )
    }
}

/// Top-level stdio NDJSON envelope matching `rust/protocol/schema/envelope.schema.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Envelope {
    #[serde(rename_all = "camelCase")]
    Cmd {
        v: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        chat_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        turn_id: Option<String>,
        command: Command,
    },
    #[serde(rename_all = "camelCase")]
    Event {
        v: u32,
        chat_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        turn_id: Option<String>,
        event: StreamEvent,
    },
    #[serde(rename_all = "camelCase")]
    Req {
        v: u32,
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        chat_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        turn_id: Option<String>,
        method: String,
        params: Value,
    },
    #[serde(rename_all = "camelCase")]
    Res {
        v: u32,
        id: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        result: Option<Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<RpcError>,
    },
}

impl Envelope {
    pub fn cmd(
        id: Option<String>,
        chat_id: Option<String>,
        turn_id: Option<String>,
        command: Command,
    ) -> Self {
        Self::Cmd {
            v: PROTOCOL_VERSION,
            id,
            chat_id,
            turn_id,
            command,
        }
    }

    pub fn event(chat_id: impl Into<String>, turn_id: Option<String>, event: StreamEvent) -> Self {
        Self::Event {
            v: PROTOCOL_VERSION,
            chat_id: chat_id.into(),
            turn_id,
            event,
        }
    }

    pub fn req(
        id: impl Into<String>,
        chat_id: Option<String>,
        turn_id: Option<String>,
        method: impl Into<String>,
        params: Value,
    ) -> Self {
        Self::Req {
            v: PROTOCOL_VERSION,
            id: id.into(),
            chat_id,
            turn_id,
            method: method.into(),
            params,
        }
    }

    pub fn ok_res(id: impl Into<String>, result: Value) -> Self {
        Self::Res {
            v: PROTOCOL_VERSION,
            id: id.into(),
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn err_res(id: impl Into<String>, error: RpcError) -> Self {
        Self::Res {
            v: PROTOCOL_VERSION,
            id: id.into(),
            ok: false,
            result: None,
            error: Some(error),
        }
    }

    pub fn protocol_version(&self) -> u32 {
        match self {
            Self::Cmd { v, .. }
            | Self::Event { v, .. }
            | Self::Req { v, .. }
            | Self::Res { v, .. } => *v,
        }
    }
}
