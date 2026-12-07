use std::collections::HashMap;
use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::framing::{FramingError, NdjsonFramer};

pub const ERR_PARSE_ERROR: i64 = -32700;
pub const ERR_INVALID_REQUEST: i64 = -32600;
pub const ERR_METHOD_NOT_FOUND: i64 = -32601;
pub const ERR_INVALID_PARAMS: i64 = -32602;
pub const ERR_INTERNAL_ERROR: i64 = -32603;
pub const ERR_REQUEST_CANCELLED: i64 = -32800;

/// JSON-RPC request ID: strictly integer or string (never null, per ACP v1 and Codex App Server).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(untagged)]
pub enum JsonRpcId {
    Number(i64),
    String(String),
}

impl fmt::Display for JsonRpcId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Number(n) => write!(f, "{n}"),
            Self::String(s) => f.write_str(s),
        }
    }
}

impl From<i64> for JsonRpcId {
    fn from(value: i64) -> Self {
        Self::Number(value)
    }
}

impl From<String> for JsonRpcId {
    fn from(value: String) -> Self {
        Self::String(value)
    }
}

impl From<&str> for JsonRpcId {
    fn from(value: &str) -> Self {
        Self::String(value.to_owned())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JsonRpcError {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

impl JsonRpcError {
    pub fn new(code: i64, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }
}

/// Outgoing wire dialect:
/// - `JsonRpc2`: includes `"jsonrpc": "2.0"` (ACP v1 and standard JSON-RPC 2.0 peers).
/// - `CodexAppServer`: omits `"jsonrpc"` on outgoing lines (Codex `app-server --stdio` JSONL).
///
/// Incoming lines are parsed identically regardless of whether `"jsonrpc"` is present.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WireDialect {
    JsonRpc2,
    CodexAppServer,
}

/// Parsed bidirectional JSON-RPC message (request, response, error response, or notification).
#[derive(Debug, Clone, PartialEq)]
pub enum JsonRpcMessage {
    Request {
        id: JsonRpcId,
        method: String,
        params: Option<Value>,
    },
    Response {
        id: JsonRpcId,
        result: Value,
    },
    ErrorResponse {
        id: JsonRpcId,
        error: JsonRpcError,
    },
    Notification {
        method: String,
        params: Option<Value>,
    },
}

impl JsonRpcMessage {
    /// Parses one JSON-RPC line (accepting both `"jsonrpc": "2.0"` and Codex's headerless JSONL).
    pub fn parse_line(line: &str) -> Result<Self, FramingError> {
        let value: Value = serde_json::from_str(line)?;
        Self::from_value(value)
    }

    pub fn from_value(value: Value) -> Result<Self, FramingError> {
        let Some(mut obj) = value.as_object().cloned() else {
            return Err(FramingError::Json(serde::de::Error::custom(
                "JSON-RPC message must be a JSON object",
            )));
        };

        let method = obj
            .remove("method")
            .and_then(|v| v.as_str().map(ToOwned::to_owned));
        let id = match obj.remove("id") {
            Some(Value::Null) | None => None,
            Some(v) => Some(serde_json::from_value::<JsonRpcId>(v)?),
        };

        match (id, method) {
            (Some(id), Some(method)) => Ok(Self::Request {
                id,
                method,
                params: obj.remove("params"),
            }),
            (None, Some(method)) => Ok(Self::Notification {
                method,
                params: obj.remove("params"),
            }),
            (Some(id), None) => {
                if let Some(err_val) = obj.remove("error") {
                    let error: JsonRpcError = serde_json::from_value(err_val)?;
                    Ok(Self::ErrorResponse { id, error })
                } else {
                    let result = obj.remove("result").unwrap_or(Value::Null);
                    Ok(Self::Response { id, result })
                }
            }
            (None, None) => Err(FramingError::Json(serde::de::Error::custom(
                "JSON-RPC message must contain `method` or `id`",
            ))),
        }
    }

    /// Serializes this message as a JSON value in the chosen wire dialect.
    pub fn to_value(&self, dialect: WireDialect) -> Value {
        let mut map = serde_json::Map::new();
        if dialect == WireDialect::JsonRpc2 {
            map.insert("jsonrpc".to_owned(), Value::String("2.0".to_owned()));
        }
        match self {
            Self::Request { id, method, params } => {
                map.insert(
                    "id".to_owned(),
                    serde_json::to_value(id).unwrap_or(Value::Null),
                );
                map.insert("method".to_owned(), Value::String(method.clone()));
                if let Some(p) = params {
                    map.insert("params".to_owned(), p.clone());
                }
            }
            Self::Response { id, result } => {
                map.insert(
                    "id".to_owned(),
                    serde_json::to_value(id).unwrap_or(Value::Null),
                );
                map.insert("result".to_owned(), result.clone());
            }
            Self::ErrorResponse { id, error } => {
                map.insert(
                    "id".to_owned(),
                    serde_json::to_value(id).unwrap_or(Value::Null),
                );
                map.insert(
                    "error".to_owned(),
                    serde_json::to_value(error).unwrap_or_else(|_| json!({ "code": ERR_INTERNAL_ERROR, "message": "serialization failed" })),
                );
            }
            Self::Notification { method, params } => {
                map.insert("method".to_owned(), Value::String(method.clone()));
                if let Some(p) = params {
                    map.insert("params".to_owned(), p.clone());
                }
            }
        }
        Value::Object(map)
    }

    /// Encodes this message as a single `\n`-terminated NDJSON line.
    pub fn encode_line(&self, dialect: WireDialect) -> Result<String, FramingError> {
        let mut s = serde_json::to_string(&self.to_value(dialect))?;
        s.push('\n');
        Ok(s)
    }
}

/// Classified inbound message from a remote JSON-RPC peer.
#[derive(Debug, Clone, PartialEq)]
pub enum IncomingRpc {
    /// Reply matching an in-flight outbound request (`method` is the original request method).
    Response {
        id: JsonRpcId,
        method: String,
        result: Value,
    },
    /// Error reply matching an in-flight outbound request.
    ErrorResponse {
        id: JsonRpcId,
        method: String,
        error: JsonRpcError,
    },
    /// Server -> Client request awaiting `respond` or `reject`.
    ServerRequest {
        id: JsonRpcId,
        method: String,
        params: Value,
    },
    /// One-way Server -> Client notification.
    Notification { method: String, params: Value },
    /// Response whose ID does not match any pending outbound request (e.g. timed-out or duplicate).
    UnmatchedResponse { id: JsonRpcId },
}

/// Generic bidirectional JSON-RPC 2.0 peer built on `NdjsonFramer`.
///
/// Tracks pending outbound requests (supporting out-of-order responses),
/// classifies inbound server requests and notifications, and formats outbound
/// frames in either `WireDialect::JsonRpc2` (ACP v1) or `WireDialect::CodexAppServer`.
#[derive(Debug)]
pub struct JsonRpcPeer {
    dialect: WireDialect,
    next_id: i64,
    string_ids: bool,
    framer: NdjsonFramer,
    pending: HashMap<String, String>,
}

impl JsonRpcPeer {
    pub fn new(dialect: WireDialect) -> Self {
        Self {
            dialect,
            next_id: 1,
            string_ids: dialect == WireDialect::CodexAppServer,
            framer: NdjsonFramer::default(),
            pending: HashMap::new(),
        }
    }

    pub fn dialect(&self) -> WireDialect {
        self.dialect
    }

    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    /// Allocates a new request ID, records it as pending, and returns `(id, encoded_ndjson_line)`.
    pub fn prepare_request(
        &mut self,
        method: impl Into<String>,
        params: Value,
    ) -> Result<(JsonRpcId, String), FramingError> {
        let method = method.into();
        let seq = self.next_id;
        self.next_id += 1;
        let id = if self.string_ids {
            JsonRpcId::String(seq.to_string())
        } else {
            JsonRpcId::Number(seq)
        };
        self.pending.insert(id.to_string(), method.clone());
        let line = JsonRpcMessage::Request {
            id: id.clone(),
            method,
            params: Some(params),
        }
        .encode_line(self.dialect)?;
        Ok((id, line))
    }

    pub fn encode_notification(
        &self,
        method: impl Into<String>,
        params: Value,
    ) -> Result<String, FramingError> {
        JsonRpcMessage::Notification {
            method: method.into(),
            params: Some(params),
        }
        .encode_line(self.dialect)
    }

    pub fn encode_response(&self, id: JsonRpcId, result: Value) -> Result<String, FramingError> {
        JsonRpcMessage::Response { id, result }.encode_line(self.dialect)
    }

    pub fn encode_error(
        &self,
        id: JsonRpcId,
        code: i64,
        message: impl Into<String>,
    ) -> Result<String, FramingError> {
        JsonRpcMessage::ErrorResponse {
            id,
            error: JsonRpcError::new(code, message),
        }
        .encode_line(self.dialect)
    }

    /// Feeds raw stdout bytes into the internal NDJSON framer and classifies every complete message.
    pub fn feed_bytes(&mut self, chunk: &[u8]) -> Vec<Result<IncomingRpc, FramingError>> {
        self.framer
            .push(chunk)
            .into_iter()
            .filter_map(|res| match res {
                Ok(line) if line.trim().is_empty() => None,
                Ok(line) => Some(self.feed_line(&line)),
                Err(err) => Some(Err(err)),
            })
            .collect()
    }

    /// Classifies one complete JSON-RPC line.
    pub fn feed_line(&mut self, line: &str) -> Result<IncomingRpc, FramingError> {
        let msg = JsonRpcMessage::parse_line(line)?;
        Ok(self.classify(msg))
    }

    /// Classifies an already-parsed `JsonRpcMessage`.
    pub fn classify(&mut self, msg: JsonRpcMessage) -> IncomingRpc {
        match msg {
            JsonRpcMessage::Request { id, method, params } => IncomingRpc::ServerRequest {
                id,
                method,
                params: params.unwrap_or_else(|| json!({})),
            },
            JsonRpcMessage::Notification { method, params } => IncomingRpc::Notification {
                method,
                params: params.unwrap_or_else(|| json!({})),
            },
            JsonRpcMessage::Response { id, result } => {
                if let Some(method) = self.pending.remove(&id.to_string()) {
                    IncomingRpc::Response { id, method, result }
                } else {
                    IncomingRpc::UnmatchedResponse { id }
                }
            }
            JsonRpcMessage::ErrorResponse { id, error } => {
                if let Some(method) = self.pending.remove(&id.to_string()) {
                    IncomingRpc::ErrorResponse { id, method, error }
                } else {
                    IncomingRpc::UnmatchedResponse { id }
                }
            }
        }
    }

    /// Drains and returns all in-flight `(id, method)` entries when the transport closes or resets.
    pub fn drain_pending(&mut self) -> Vec<(String, String)> {
        self.pending.drain().collect()
    }
}
