//! Validation of frames received from an authenticated client.
//!
//! Clients may send `cmd` frames (Host -> Core), `res` frames (answers to
//! capability `req`s), and daemon-local `clankerd/*` session RPC `req` frames
//! (`clankerd/list_sessions`, `clankerd/attach_session`, `clankerd/detach_session`).
//! Everything else is answered with an error `res` without touching the
//! multiplexer, and the connection stays open.

use clanker_protocol::{is_service_rpc_method, Envelope, FramingError, RpcError, PROTOCOL_VERSION};
use serde_json::Value;

use crate::INTERNAL_ID_PREFIX;

pub const METHOD_LIST_SESSIONS: &str = "clankerd/list_sessions";
pub const METHOD_ATTACH_SESSION: &str = "clankerd/attach_session";
pub const METHOD_DETACH_SESSION: &str = "clankerd/detach_session";
pub const METHOD_DRAIN: &str = "clankerd/drain";

pub const ERR_INVALID_FRAME: &str = "INVALID_FRAME";
pub const ERR_UNSUPPORTED_VERSION: &str = "UNSUPPORTED_VERSION";
pub const ERR_RESERVED_ID: &str = "RESERVED_ID";
pub const ERR_FRAME_TOO_LARGE: &str = "FRAME_TOO_LARGE";
pub const ERR_INVALID_PARAMS: &str = "INVALID_PARAMS";
pub const ERR_DAEMON_DRAINING: &str = "DAEMON_DRAINING";
/// `res` id used when a rejected frame carried no usable `id`.
pub const FALLBACK_FRAME_ID: &str = "clankerd:frame";

#[derive(Debug, Clone, PartialEq)]
pub enum Inbound {
    /// Valid `cmd` frame; forward with its id namespaced to the client.
    Command(Box<Envelope>),
    /// Valid `res` frame answering a capability `req`; forward unchanged.
    Response,
    /// Valid daemon-local RPC `req` frame (e.g. `clankerd/list_sessions`).
    DaemonReq {
        id: String,
        chat_id: Option<String>,
        method: String,
        params: Value,
    },
    /// Valid daemon service RPC `req` frame (`clanker/*`, executed off-loop on worker pool).
    ServiceReq {
        id: String,
        method: String,
        params: Value,
    },
    /// Answer with `Envelope::err_res(id, error)`.
    Reject { id: String, error: RpcError },
}

pub fn is_session_rpc_method(method: &str) -> bool {
    matches!(
        method,
        METHOD_LIST_SESSIONS | METHOD_ATTACH_SESSION | METHOD_DETACH_SESSION | METHOD_DRAIN
    )
}

pub fn classify(line: &str) -> Inbound {
    let Ok(value) = serde_json::from_str::<Value>(line) else {
        return reject(
            FALLBACK_FRAME_ID,
            ERR_INVALID_FRAME,
            "frame is not valid JSON",
        );
    };
    let id = value
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(FALLBACK_FRAME_ID)
        .to_owned();
    let envelope = match serde_json::from_value::<Envelope>(value) {
        Ok(env) => env,
        Err(err) => {
            return reject(
                &id,
                ERR_INVALID_FRAME,
                &format!("frame does not match the v1 envelope: {err}"),
            )
        }
    };
    if envelope.protocol_version() != PROTOCOL_VERSION {
        return reject(
            &id,
            ERR_UNSUPPORTED_VERSION,
            &format!("only protocol v{PROTOCOL_VERSION} is supported"),
        );
    }
    match envelope {
        Envelope::Cmd {
            id: Some(ref cmd_id),
            ..
        } if cmd_id.starts_with(INTERNAL_ID_PREFIX) => reject(
            &id,
            ERR_RESERVED_ID,
            &format!("ids starting with `{INTERNAL_ID_PREFIX}` are reserved for the daemon"),
        ),
        env @ Envelope::Cmd { .. } => Inbound::Command(Box::new(env)),
        Envelope::Res { .. } => Inbound::Response,
        Envelope::Req {
            id: req_id,
            chat_id,
            method,
            params,
            ..
        } if is_session_rpc_method(&method) => {
            if req_id.starts_with(INTERNAL_ID_PREFIX) {
                reject(
                    &id,
                    ERR_RESERVED_ID,
                    &format!(
                        "ids starting with `{INTERNAL_ID_PREFIX}` are reserved for the daemon"
                    ),
                )
            } else {
                Inbound::DaemonReq {
                    id: req_id,
                    chat_id,
                    method,
                    params,
                }
            }
        }
        Envelope::Req {
            id: req_id,
            method,
            params,
            ..
        } if is_service_rpc_method(&method) => {
            if req_id.starts_with(INTERNAL_ID_PREFIX) {
                reject(
                    &id,
                    ERR_RESERVED_ID,
                    &format!(
                        "ids starting with `{INTERNAL_ID_PREFIX}` are reserved for the daemon"
                    ),
                )
            } else {
                Inbound::ServiceReq {
                    id: req_id,
                    method,
                    params,
                }
            }
        }
        Envelope::Event { .. } | Envelope::Req { .. } => reject(
            &id,
            ERR_INVALID_FRAME,
            "clients may only send `cmd`, `res`, `clankerd/*` session RPC, and `clanker/*` service RPC frames",
        ),
    }
}

/// Error response for a line the NDJSON reader could not frame.
pub fn framing_rejection(err: &FramingError) -> (String, RpcError) {
    let code = match err {
        FramingError::LineTooLarge { .. } => ERR_FRAME_TOO_LARGE,
        _ => ERR_INVALID_FRAME,
    };
    (
        FALLBACK_FRAME_ID.to_owned(),
        RpcError::new(code, err.to_string()),
    )
}

fn reject(id: &str, code: &str, message: &str) -> Inbound {
    Inbound::Reject {
        id: id.to_owned(),
        error: RpcError::new(code, message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(line: &str) -> Option<(String, String)> {
        match classify(line) {
            Inbound::Command(_)
            | Inbound::Response
            | Inbound::DaemonReq { .. }
            | Inbound::ServiceReq { .. } => None,
            Inbound::Reject { id, error } => Some((id, error.code)),
        }
    }

    #[test]
    fn forwards_commands_and_capability_responses() {
        assert_eq!(
            code(r#"{"v":1,"kind":"cmd","id":"q","command":{"type":"active_pids"}}"#),
            None
        );
        assert_eq!(
            code(
                r#"{"v":1,"kind":"cmd","chatId":"c","command":{"type":"stop_turn","mode":"cancel"}}"#
            ),
            None
        );
        assert_eq!(
            code(r#"{"v":1,"kind":"res","id":"cap-1","ok":true,"result":{}}"#),
            None
        );
    }

    #[test]
    fn classifies_daemon_session_rpcs() {
        for (method, params) in [
            (METHOD_LIST_SESSIONS, "{}"),
            (METHOD_ATTACH_SESSION, r#"{"chatId":"c1","replay":true}"#),
            (METHOD_DETACH_SESSION, r#"{"chatId":"c1"}"#),
            (METHOD_DRAIN, "{}"),
        ] {
            let line = format!(
                r#"{{"v":1,"kind":"req","id":"r-1","method":"{method}","params":{params}}}"#
            );
            assert!(
                matches!(classify(&line), Inbound::DaemonReq { method: ref m, .. } if m == method),
                "expected DaemonReq for {method}"
            );
        }
        // Reserved id prefix on daemon RPC is rejected.
        assert_eq!(
            code(
                r#"{"v":1,"kind":"req","id":"clankerd:x","method":"clankerd/list_sessions","params":{}}"#
            ),
            Some(("clankerd:x".into(), ERR_RESERVED_ID.into()))
        );
    }

    #[test]
    fn rejects_malformed_and_wrong_direction_frames() {
        let bad = |l: &str| code(l).expect("should reject");
        assert_eq!(
            bad("{oops"),
            (FALLBACK_FRAME_ID.into(), ERR_INVALID_FRAME.into())
        );
        assert_eq!(
            bad(r#"{"v":1,"kind":"cmd","id":"u","command":{"type":"nope"}}"#),
            ("u".into(), ERR_INVALID_FRAME.into())
        );
        assert_eq!(
            bad(r#"{"v":1,"kind":"event","chatId":"c","event":{"type":"delta","text":"x"}}"#).1,
            ERR_INVALID_FRAME
        );
        assert_eq!(
            bad(r#"{"v":1,"kind":"req","id":"r","method":"m","params":{}}"#).1,
            ERR_INVALID_FRAME
        );
        assert_eq!(
            bad(r#"{"v":2,"kind":"cmd","id":"v2","command":{"type":"active_pids"}}"#),
            ("v2".into(), ERR_UNSUPPORTED_VERSION.into())
        );
        assert_eq!(
            bad(r#"{"v":1,"kind":"cmd","id":"clankerd:probe:1","command":{"type":"active_pids"}}"#)
                .1,
            ERR_RESERVED_ID
        );
    }

    #[test]
    fn framing_errors_map_to_codes() {
        let (id, err) = framing_rejection(&FramingError::LineTooLarge { max: 8 });
        assert_eq!(id, FALLBACK_FRAME_ID);
        assert_eq!(err.code, ERR_FRAME_TOO_LARGE);
    }
}
