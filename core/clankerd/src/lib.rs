//! `clankerd`: the local Clanker daemon.
//!
//! Hosts the `clanker-core` [`Multiplexer`](clanker_core::Multiplexer) behind an
//! authenticated local endpoint instead of stdio:
//!
//! - **Transport:** Unix domain socket (`0o600`, default in `$TMPDIR`) or a
//!   Windows named pipe restricted to the current user and `SYSTEM`.
//! - **Framing:** NDJSON lines carrying the frozen v1 envelope from
//!   `rust/protocol/schema/envelope.schema.json`.
//! - **Auth:** the first frame on every connection must be a
//!   `clankerd/authenticate` `req` carrying the bearer token; anything else is
//!   answered with an `UNAUTHENTICATED` `res` and the connection is closed.
//! - **Lifetime:** `--parent-pid` watchdog, idle shutdown timer, `shutdown`
//!   command and SIGTERM/SIGINT/Ctrl+C all end in the same teardown, which
//!   reaps every child CLI tree before the process exits.

// A daemon outlives whoever reads its stderr: use `clanker_core::log_line!`.
#![deny(clippy::print_stderr)]

pub mod acp_host;
pub mod agent_bridge;
pub mod agent_bridge_events;
pub mod agent_bridge_files;
pub mod agent_bridge_oauth;
pub mod agent_bridge_work;
#[allow(clippy::print_stderr)] // a short command whose caller waits for it
pub mod audio_capture;
#[cfg(target_os = "macos")]
mod audio_capture_macos;
pub mod auth;
pub mod autostart;
pub mod cloud;
pub mod code_sync;
pub mod config;
pub mod ctl_server;
pub mod daemon;
pub mod dots_batch;
#[allow(clippy::print_stderr)] // a short command whose caller waits for it
pub mod dots_cli;
mod dots_github;
pub mod frames;
pub mod hub;
pub mod hub_care;
pub mod hub_channels;
pub mod hub_chats;
pub mod hub_code;
pub mod hub_core;
pub mod hub_home;
pub mod hub_record;
pub mod hub_rules;
pub mod hub_shelf;
pub mod hub_web;
pub mod hub_web_http;
pub mod link;
pub mod node_info;
pub mod node_setup;
pub mod nodes;
pub mod personal;
pub mod project_files;
pub mod remote;
pub mod remote_gateway;
pub mod routine_orchestrator;
pub mod services;
pub mod shelf_sync;
pub mod sign_in;
pub mod signals;
pub mod state;
pub mod transport;
pub mod turn_journal;
pub mod watchdog;
pub mod workspace_sync;

pub use acp_host::{is_acp_capability_method, resolve_workspace_path, AcpHostManager};
pub use auth::{AuthOutcome, Token, TokenError, AUTH_METHOD};
pub use config::{
    parse_args, parse_args_with_shared_env, Action, Config, ConfigError,
    DEFAULT_SHARED_IDLE_TIMEOUT, SHARED_ENV,
};
pub use ctl_server::{timing_safe_eq, CtlServer, TokenContext, WORKER_FORBIDDEN_OPS};
pub use daemon::{run, DaemonError, ShutdownReason};
pub use frames::{
    ERR_DAEMON_DRAINING, METHOD_ATTACH_SESSION, METHOD_DETACH_SESSION, METHOD_DRAIN,
    METHOD_LIST_SESSIONS,
};
pub use hub::{
    AttachSessionResult, DetachSessionResult, SessionHub, SessionSummary, HOST_REQ_TIMEOUT,
    SESSION_BUFFER_LIMIT,
};
pub use hub_core::{
    ApprovalId, AttachOutcome, ClientDeliveryState, ClientId, HubApprovalDisposition, HubCore,
    HubEventKind, Seq, SequencedEvent,
};
pub use routine_orchestrator::{summarize_run, RoutineOrchestrator};
pub use state::{compute_current_exe_sha256, default_shared_state_path, SharedDaemonState};
pub use turn_journal::{JournalOp, ToolCallSnapshot, TurnAccumulator, TurnSnapshot};

/// Environment variable the parent uses to hand over the bearer token.
/// `clankerd` removes it from its own environment so child CLIs never inherit it.
pub const TOKEN_ENV: &str = "CLANKERD_TOKEN";

/// Prefix reserved for correlation IDs the daemon injects itself (idle probes,
/// auth fallbacks). Client `cmd` frames using it are rejected.
pub const INTERNAL_ID_PREFIX: &str = "clankerd:";
