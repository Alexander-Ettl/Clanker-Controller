//! Native Codex App Server slash-command definitions and capability gating.

use std::collections::HashSet;

use serde_json::{json, Value};

/// One composer slash command backed by stable Codex App Server JSON-RPC methods.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppServerCommandSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub methods: &'static [&'static str],
}

/// Dispatch table matching `APP_SERVER_COMMANDS` in `ai-chat-panel/lib/codex-app-server.js`.
pub const APP_SERVER_COMMANDS: &[AppServerCommandSpec] = &[
    AppServerCommandSpec {
        name: "review",
        description: "Review uncommitted changes, or use the text as custom review instructions",
        methods: &["review/start"],
    },
    AppServerCommandSpec {
        name: "goal",
        description: "Show, set, or clear the current Codex goal",
        methods: &["thread/goal/get", "thread/goal/set", "thread/goal/clear"],
    },
    AppServerCommandSpec {
        name: "status",
        description: "Show the current thread, goal, and usage status",
        methods: &[
            "thread/goal/get",
            "account/usage/read",
            "account/rateLimits/read",
        ],
    },
    AppServerCommandSpec {
        name: "model",
        description: "List models available to this Codex installation",
        methods: &["model/list"],
    },
    AppServerCommandSpec {
        name: "skills",
        description: "List skills available in this workspace",
        methods: &["skills/list"],
    },
    AppServerCommandSpec {
        name: "mcp",
        description: "List configured MCP servers and their status",
        methods: &["mcpServerStatus/list"],
    },
    AppServerCommandSpec {
        name: "hooks",
        description: "List hooks available in this workspace",
        methods: &["hooks/list"],
    },
    AppServerCommandSpec {
        name: "plugins",
        description: "List Codex plugins available in this workspace",
        methods: &["plugin/list"],
    },
    AppServerCommandSpec {
        name: "apps",
        description: "List apps available to Codex",
        methods: &["app/list"],
    },
    AppServerCommandSpec {
        name: "permissions",
        description: "List permission profiles available in this workspace",
        methods: &["permissionProfile/list"],
    },
    AppServerCommandSpec {
        name: "experimental",
        description: "List Codex experimental features",
        methods: &["experimentalFeature/list"],
    },
    AppServerCommandSpec {
        name: "usage",
        description: "Show Codex usage and rate limits",
        methods: &["account/usage/read", "account/rateLimits/read"],
    },
];

/// Filters `APP_SERVER_COMMANDS` to those whose required methods are all supported by the server.
pub fn commands_for_methods(available: &HashSet<String>) -> Vec<(&'static str, &'static str)> {
    APP_SERVER_COMMANDS
        .iter()
        .filter(|cmd| cmd.methods.iter().all(|m| available.contains(*m)))
        .map(|cmd| (cmd.name, cmd.description))
        .collect()
}

/// Resolves single-RPC App Server slash commands into `(method, params)`.
pub fn single_command_rpc(name: &str, thread_id: &str, cwd: &str) -> Option<(&'static str, Value)> {
    match name {
        "model" => Some(("model/list", json!({}))),
        "skills" => Some(("skills/list", json!({ "cwds": [cwd] }))),
        "mcp" => Some(("mcpServerStatus/list", json!({ "threadId": thread_id }))),
        "hooks" => Some(("hooks/list", json!({ "cwds": [cwd] }))),
        "plugins" => Some(("plugin/list", json!({ "cwds": [cwd] }))),
        "apps" => Some(("app/list", json!({ "threadId": thread_id }))),
        "permissions" => Some(("permissionProfile/list", json!({ "cwd": cwd }))),
        "experimental" => Some(("experimentalFeature/list", json!({ "threadId": thread_id }))),
        _ => None,
    }
}
