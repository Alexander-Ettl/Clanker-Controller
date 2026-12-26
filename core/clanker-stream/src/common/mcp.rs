//! The local `clanker` MCP server a chat offers to its agent.
//!
//! The extension writes the server's `--mcp-config` file (`extensions/chat/lib/reaction-mcp.ts`) and names it in
//! [`MCP_CONFIG_ENV`]. Claude and Copilot take that path as an argument; Codex and ACP agents want the entry itself.

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};

pub const MCP_CONFIG_ENV: &str = "CLANKER_REACTION_MCP_CONFIG";

/// The chat's control values. The config file is shared, so it never holds them; they travel per process.
const CTL_ENV: [&str; 4] = [
    "CLANKER_CTL_SOCKET",
    "CLANKER_CTL_TOKEN",
    "CLANKER_CTL_MAILBOX",
    "CLANKER_CTL_WORKER",
];

pub fn mcp_config_path(env: &BTreeMap<String, String>) -> Option<&str> {
    env.get(MCP_CONFIG_ENV)
        .map(String::as_str)
        .filter(|path| !path.trim().is_empty())
}

/// Claude's `--settings` file with the project's PreToolUse rules (`extensions/chat/lib/command-guard.ts`).
pub const CLAUDE_SETTINGS_ENV: &str = "CLANKER_CLAUDE_SETTINGS";

pub fn claude_settings_path(env: &BTreeMap<String, String>) -> Option<&str> {
    env.get(CLAUDE_SETTINGS_ENV)
        .map(String::as_str)
        .filter(|path| !path.trim().is_empty())
}

/// `mcpServers` of the config file. A missing or broken file means no server, never a failed turn.
fn servers(env: &BTreeMap<String, String>) -> Map<String, Value> {
    mcp_config_path(env)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|config| config["mcpServers"].as_object().cloned())
        .unwrap_or_default()
}

/// Entries for ACP `session/new` and `session/load`. ACP agents often start MCP servers with a clean environment,
/// so the control values are passed by name and value.
pub fn acp_mcp_servers(env: &BTreeMap<String, String>) -> Vec<Value> {
    servers(env)
        .into_iter()
        .map(|(name, server)| {
            let mut vars: Vec<Value> = server["env"]
                .as_object()
                .into_iter()
                .flatten()
                .map(|(key, value)| json!({ "name": key, "value": value }))
                .collect();
            vars.extend(
                CTL_ENV
                    .iter()
                    .filter_map(|key| env.get(*key).map(|v| json!({ "name": key, "value": v }))),
            );
            json!({ "name": name, "command": server["command"], "args": server["args"], "env": vars })
        })
        .collect()
}

/// `config` for a Codex `thread/start` or `thread/resume`. Codex adds these to the user's own servers and forwards
/// the named variables from its environment.
pub fn codex_mcp_config(env: &BTreeMap<String, String>) -> Option<Value> {
    let entries: Map<String, Value> = servers(env)
        .into_iter()
        .map(|(name, server)| {
            let entry = json!({
                "command": server["command"],
                "args": server["args"],
                "env": server["env"],
                "env_vars": CTL_ENV,
            });
            (name, entry)
        })
        .collect();
    (!entries.is_empty()).then(|| json!({ "mcp_servers": entries }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env_with_config(text: &str, tag: &str) -> (BTreeMap<String, String>, std::path::PathBuf) {
        let file =
            std::env::temp_dir().join(format!("clanker-mcp-{tag}-{}.json", std::process::id()));
        std::fs::write(&file, text).unwrap();
        let env = BTreeMap::from([
            (
                MCP_CONFIG_ENV.to_owned(),
                file.to_string_lossy().into_owned(),
            ),
            ("CLANKER_CTL_TOKEN".to_owned(), "tok".to_owned()),
            ("OTHER_SECRET".to_owned(), "never".to_owned()),
        ]);
        (env, file)
    }

    #[test]
    fn acp_and_codex_get_the_server_with_only_the_control_values() {
        let config = r#"{"mcpServers":{"clanker":{"type":"stdio","command":"node","args":["s.js"],"env":{"ELECTRON_RUN_AS_NODE":"1"}}}}"#;
        let (env, file) = env_with_config(config, "ok");
        assert_eq!(
            acp_mcp_servers(&env),
            [
                json!({ "name": "clanker", "command": "node", "args": ["s.js"], "env": [
                { "name": "ELECTRON_RUN_AS_NODE", "value": "1" },
                { "name": "CLANKER_CTL_TOKEN", "value": "tok" },
            ] })
            ]
        );
        let codex = codex_mcp_config(&env).unwrap();
        let server = &codex["mcp_servers"]["clanker"];
        assert_eq!(server["command"], "node");
        assert_eq!(server["env_vars"][1], "CLANKER_CTL_TOKEN");
        assert!(
            !codex.to_string().contains("tok\""),
            "the token itself stays out"
        );
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn a_missing_or_broken_config_offers_nothing() {
        assert!(acp_mcp_servers(&BTreeMap::new()).is_empty());
        let (env, file) = env_with_config("{not json", "bad");
        assert!(acp_mcp_servers(&env).is_empty());
        assert!(codex_mcp_config(&env).is_none());
        std::fs::remove_file(file).unwrap();
    }
}
