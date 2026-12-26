//! Codex CLI stream parser & `ProviderDriver` (`codex exec --json` and `app-server` normalization).

pub mod diff;
pub mod normalize;

use clanker_protocol::{PermissionMode, StreamEvent};
use serde_json::Value;

use crate::common::driver::{
    DriverAction, DriverError, DriverFinish, DriverTurnRequest, ProviderDriver, SpawnSpec,
};
use crate::common::events::{delta, diagnostic, turn_complete, turn_complete_interrupted};
use crate::common::text::is_signed_out_stderr;
use crate::common::tools::field_str;

pub use diff::{
    attachment_prompt, codex_attachment_input, codex_result_text, is_clear_goal_arg,
    is_missing_session_error, is_transient_codex_error, is_writer_lock_error, review_target,
    CodexDiffState, CODEX_CONTINUE,
};
pub use normalize::{
    is_supported_app_server_request, normalize_app_server_notification,
    normalize_app_server_request, normalize_codex_value, unwrap_powershell_command,
    CodexNormalizer, CodexTextState, CodexTokenState, NormalizedCodexEvent,
    APP_SERVER_APPROVAL_METHODS, APP_SERVER_QUESTION_METHOD, CODEX_AGENT,
};

/// What a turn in the cloud ends with when only the connection to it is gone.
pub const CODEX_CLOUD_LOST: &str =
    "The connection to Codex’s cloud was interrupted. Codex goes on there, and its answer follows here.";

#[derive(Debug, Default)]
struct CodexDriverState {
    normalizer: CodexNormalizer,
    active: bool,
    /// The provider has the message; from here on a lost connection does not mean lost work.
    turn_started: bool,
    turn_completed: bool,
    last_diagnostic: String,
    sign_in_diagnostic: String,
}

/// Codex CLI stream parser & `ProviderDriver` for `codex exec --json` (and `__appServer` lines).
#[derive(Debug, Default)]
pub struct CodexDriver {
    state: Option<Box<CodexDriverState>>,
    cloud: bool,
}

/// Value-namespace unit constructor retained for Phase 1 stub compatibility (`Box::new(CodexDriver)`).
#[allow(non_upper_case_globals)]
pub const CodexDriver: CodexDriver = CodexDriver::const_default();

impl CodexDriver {
    pub const fn const_default() -> Self {
        Self {
            state: None,
            cloud: false,
        }
    }

    pub fn new() -> Self {
        Self {
            state: Some(Box::new(CodexDriverState::default())),
            cloud: false,
        }
    }

    /// Codex Cloud, through the same command: the thread runs at OpenAI with the sign-in of this computer.
    pub fn cloud() -> Self {
        Self {
            cloud: true,
            ..Self::new()
        }
    }

    /// `codex exec --cloud`. The project follows from the GitHub `origin` of the folder; sandbox and approval
    /// settings are for local runs only.
    fn cloud_spawn_spec(req: &DriverTurnRequest) -> SpawnSpec {
        let cmd = &req.cmd;
        let given = |value: &Option<String>| value.clone().filter(|s| !s.is_empty());
        let mut args = vec!["exec".to_owned()];
        if let Some(id) = given(&cmd.resume) {
            args.extend(["resume".to_owned(), id]);
        }
        for file in &cmd.attachments {
            args.extend(["-i".to_owned(), file.clone()]);
        }
        args.extend(["--cloud".to_owned(), "--json".to_owned()]);
        if let Some(model) = given(&cmd.model) {
            args.extend(["-m".to_owned(), model]);
        }
        if let Some(effort) = given(&cmd.effort) {
            args.extend(["--effort".to_owned(), effort]);
        }
        args.push("-".to_owned());
        SpawnSpec {
            command: given(&cmd.binary_path).unwrap_or_else(|| "codex".to_owned()),
            args,
            input: format!("{}\n", cmd.prompt),
            keep_stdin_open: false,
            cwd: cmd.cwd.clone(),
            env: cmd.env.clone(),
        }
    }

    fn state_mut(&mut self) -> &mut CodexDriverState {
        self.state.get_or_insert_with(Default::default)
    }

    /// Builds a `codex exec` `SpawnSpec` matching `StreamEngine#commandFor('codex', ...)`.
    pub fn spawn_spec(req: &DriverTurnRequest) -> SpawnSpec {
        let cmd = &req.cmd;
        let command = cmd
            .binary_path
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("codex")
            .to_owned();
        let full_prompt = attachment_prompt(&cmd.prompt, &cmd.attachments);
        let mut model_args = Vec::new();
        if let Some(model) = cmd.model.as_deref().filter(|s| !s.is_empty()) {
            model_args.push("-m".to_owned());
            model_args.push(model.to_owned());
        }
        let mut effort_args = Vec::new();
        if let Some(effort) = cmd.effort.as_deref().filter(|s| !s.is_empty()) {
            effort_args.push("-c".to_owned());
            effort_args.push(format!("model_reasoning_effort=\"{effort}\""));
        }

        let (args, input) =
            if let Some(sub) = cmd.codex_command.as_deref().filter(|s| !s.is_empty()) {
                let mut a = vec!["exec".to_owned(), sub.to_owned()];
                a.extend(cmd.codex_command_args.iter().cloned());
                a.push("--json".to_owned());
                a.push("--skip-git-repo-check".to_owned());
                a.extend(model_args);
                a.extend(effort_args);
                let inp = if full_prompt.is_empty() {
                    String::new()
                } else {
                    a.push("-".to_owned());
                    format!("{full_prompt}\n")
                };
                (a, inp)
            } else {
                let perm_mode = cmd.permission_mode.unwrap_or(PermissionMode::FullAccess);
                let sandbox = match perm_mode {
                    PermissionMode::FullAccess => "danger-full-access",
                    PermissionMode::Auto | PermissionMode::Ask => "workspace-write",
                };
                let approval_policy = match perm_mode {
                    PermissionMode::FullAccess => "never",
                    PermissionMode::Auto | PermissionMode::Ask => "on-request",
                };
                let approvals_reviewer = match perm_mode {
                    PermissionMode::Auto => "auto_review",
                    PermissionMode::Ask | PermissionMode::FullAccess => "user",
                };
                let approval_args = vec![
                    "-c".to_owned(),
                    format!("approval_policy=\"{approval_policy}\""),
                    "-c".to_owned(),
                    format!("approvals_reviewer=\"{approvals_reviewer}\""),
                ];
                let mut a = if let Some(resume) = cmd.resume.as_deref().filter(|s| !s.is_empty()) {
                    let mut v = vec![
                        "exec".to_owned(),
                        "resume".to_owned(),
                        resume.to_owned(),
                        "--json".to_owned(),
                        "-c".to_owned(),
                        format!("sandbox_mode=\"{sandbox}\""),
                    ];
                    v.extend(approval_args);
                    v
                } else {
                    let mut v = vec![
                        "exec".to_owned(),
                        "--json".to_owned(),
                        "--sandbox".to_owned(),
                        sandbox.to_owned(),
                    ];
                    if perm_mode == PermissionMode::Auto {
                        v.push("--approve-for-me".to_owned());
                    }
                    v.extend(approval_args);
                    v
                };
                a.push("--skip-git-repo-check".to_owned());
                a.extend(model_args);
                a.extend(effort_args);
                a.push("-".to_owned());
                (a, format!("{full_prompt}\n"))
            };

        SpawnSpec {
            command,
            args,
            input,
            keep_stdin_open: false,
            cwd: cmd.cwd.clone(),
            env: cmd.env.clone(),
        }
    }
}

impl ProviderDriver for CodexDriver {
    fn id(&self) -> &str {
        CODEX_AGENT
    }

    fn is_active(&self) -> bool {
        self.state.as_ref().is_some_and(|s| s.active)
    }

    fn start_turn(&mut self, req: &DriverTurnRequest) -> Result<Vec<DriverAction>, DriverError> {
        let recovering = req.cmd.attempt.unwrap_or(0) > 0;
        let state = self.state_mut();
        state.normalizer.reset_for_turn(&req.cmd.cwd, recovering);
        state.active = true;
        state.turn_started = false;
        state.turn_completed = false;
        state.last_diagnostic.clear();
        state.sign_in_diagnostic.clear();
        Ok(vec![DriverAction::Spawn(if self.cloud {
            Self::cloud_spawn_spec(req)
        } else {
            Self::spawn_spec(req)
        })])
    }

    fn feed_stdout(&mut self, line: &str) -> Vec<DriverAction> {
        if line.trim().is_empty() {
            return Vec::new();
        }
        let state = self.state_mut();
        let Ok(raw) = serde_json::from_str::<Value>(line) else {
            let events = state.normalizer.dispatch(NormalizedCodexEvent {
                event: delta(CODEX_AGENT, line),
                block: false,
                fallback: false,
                fallback_start: None,
                changes: None,
                collab_item: None,
            });
            return events.into_iter().map(DriverAction::Emit).collect();
        };

        if field_str(Some(&raw), "type") == "turn.started" {
            state.normalizer.snapshot_repos();
            state.turn_started = true;
        }

        if let Some(child_evs) = state.normalizer.consume_child_thread_event(&raw) {
            return child_evs.into_iter().map(DriverAction::Emit).collect();
        }

        let mut actions = Vec::new();

        // App-server token usage updates carried via __appServer envelope.
        if raw
            .get("__appServer")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            && field_str(Some(&raw), "method") == "thread/tokenUsage/updated"
        {
            let params = raw.get("params").cloned().unwrap_or(Value::Null);
            for ev in state.normalizer.tokens.apply_app_server_usage(&params) {
                actions.push(DriverAction::Emit(ev));
            }
            return actions;
        }

        // `codex exec` turn.completed token usage.
        if let Some(usage_ev) = state.normalizer.tokens.apply_exec_raw(&raw) {
            actions.push(DriverAction::Emit(usage_ev));
        }

        if let Some(norm) = normalize_codex_value(&raw) {
            for ev in state.normalizer.dispatch(norm) {
                if matches!(ev, StreamEvent::TurnComplete(_)) {
                    if state.turn_completed {
                        continue;
                    }
                    state.turn_completed = true;
                    state.active = false;
                }
                actions.push(DriverAction::Emit(ev));
            }
        }
        actions
    }

    fn feed_stderr(&mut self, line: &str) -> Vec<DriverAction> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let state = self.state_mut();
        if !trimmed.to_ascii_lowercase().starts_with("warning:") {
            let tail: String = trimmed
                .chars()
                .rev()
                .take(16384)
                .collect::<String>()
                .chars()
                .rev()
                .collect();
            state.last_diagnostic = tail;
        }
        if state.sign_in_diagnostic.is_empty() && is_signed_out_stderr(trimmed) {
            let cleaned = trimmed
                .strip_prefix("Error:")
                .or_else(|| trimmed.strip_prefix("error:"))
                .map(str::trim_start)
                .unwrap_or(trimmed);
            state.sign_in_diagnostic = cleaned.chars().take(240).collect();
        }
        vec![DriverAction::Emit(diagnostic(CODEX_AGENT, line, ""))]
    }

    fn cancel(&mut self, interrupt: bool) -> Vec<DriverAction> {
        let state = self.state_mut();
        if !state.active {
            return Vec::new();
        }
        state.active = false;
        state.turn_started = false;
        let mut actions = vec![DriverAction::KillChild];
        if interrupt {
            actions.push(DriverAction::Emit(turn_complete_interrupted(
                CODEX_AGENT,
                None,
            )));
        }
        actions
    }

    fn finish(&mut self, status: DriverFinish) -> Vec<DriverAction> {
        let cloud = self.cloud;
        let state = self.state_mut();
        state.active = false;
        if state.turn_completed {
            return Vec::new();
        }
        if cloud && state.turn_started && state.sign_in_diagnostic.is_empty() {
            state.turn_completed = true;
            return vec![
                DriverAction::Emit(StreamEvent::Error {
                    code: Some("CLOUD_LOST".to_owned()),
                    message: CODEX_CLOUD_LOST.to_owned(),
                    fatal: None,
                    agent: Some(CODEX_AGENT.to_owned()),
                    extra: std::collections::BTreeMap::new(),
                }),
                DriverAction::Emit(turn_complete(CODEX_AGENT)),
            ];
        }
        let mut actions = Vec::new();
        let non_zero = status.exit_code.unwrap_or(0) != 0 || status.signal.is_some();
        for ev in state.normalizer.drain_active_subagents(non_zero) {
            actions.push(DriverAction::Emit(ev));
        }
        if !state.normalizer.saw_output {
            if let Some(code) = status.exit_code.filter(|&c| c != 0) {
                let text = if !state.sign_in_diagnostic.is_empty() {
                    format!("Codex error: Not signed in. {}", state.sign_in_diagnostic)
                } else if !state.last_diagnostic.is_empty() {
                    state.last_diagnostic.clone()
                } else {
                    format!("codex exited with code {code}.")
                };
                actions.push(DriverAction::Emit(delta(CODEX_AGENT, text)));
            } else if !state.last_diagnostic.is_empty() {
                actions.push(DriverAction::Emit(delta(
                    CODEX_AGENT,
                    state.last_diagnostic.clone(),
                )));
            }
        }
        state.turn_completed = true;
        actions.push(DriverAction::Emit(turn_complete(CODEX_AGENT)));
        actions
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::fs;
    use std::path::{Path, PathBuf};

    use clanker_protocol::{JsonRpcId, PermissionMode, StartTurnCommand};
    use serde_json::{json, Value};

    use super::*;

    fn fixtures_dir() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../extensions/chat/test/fixtures/providers/codex/0.174.0")
    }

    fn replay_fixture(name: &str) {
        let dir = fixtures_dir();
        let jsonl = fs::read_to_string(dir.join(format!("{name}.jsonl")))
            .expect("read codex fixture jsonl");
        let expected: Value = serde_json::from_str(
            &fs::read_to_string(dir.join(format!("{name}.expected.json")))
                .expect("read codex fixture expected.json"),
        )
        .expect("parse expected.json");

        let mut driver = CodexDriver::new();
        let mut actual_events: Vec<Value> = Vec::new();
        for line in jsonl.lines().filter(|l| !l.trim().is_empty()) {
            for action in driver.feed_stdout(line) {
                if let DriverAction::Emit(ev) = action {
                    actual_events.push(serde_json::to_value(&ev).expect("serialize StreamEvent"));
                }
            }
        }
        assert_eq!(
            Value::Array(actual_events),
            expected,
            "Codex fixture `{name}` diverged from golden expected.json"
        );
    }

    #[test]
    fn codex_fixture_text_matches_golden_exactly() {
        replay_fixture("text");
    }

    #[test]
    fn codex_fixture_tool_matches_golden_exactly() {
        replay_fixture("tool");
    }

    #[test]
    fn codex_fixture_rate_limit_matches_golden_exactly() {
        replay_fixture("rate-limit");
    }

    #[test]
    fn codex_fixture_signed_out_matches_golden_exactly() {
        replay_fixture("signed-out");
    }

    #[test]
    fn powershell_command_unwrapping_and_nonzero_exit_code() {
        let mut driver = CodexDriver::new();
        let start_line = json!({
            "type": "item.started",
            "item": {
                "id": "cmd_ps",
                "type": "command_execution",
                "command": "\"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\" -Command 'Get-ChildItem\nWrite-Host ok'"
            }
        })
        .to_string();
        let start_events: Vec<Value> = driver
            .feed_stdout(&start_line)
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                _ => None,
            })
            .collect();
        assert_eq!(
            start_events,
            vec![json!({
                "type": "tool_start",
                "toolId": "cmd_ps",
                "name": "bash",
                "command": "Get-ChildItem\nWrite-Host ok",
                "file": "",
                "agent": "codex"
            })]
        );

        let end_line = json!({
            "type": "item.completed",
            "item": {
                "id": "cmd_ps",
                "type": "command_execution",
                "aggregated_output": "boom\n",
                "exit_code": 2
            }
        })
        .to_string();
        let end_events: Vec<Value> = driver
            .feed_stdout(&end_line)
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                _ => None,
            })
            .collect();
        assert_eq!(
            end_events,
            vec![json!({
                "type": "tool_end",
                "toolId": "cmd_ps",
                "output": "boom\n",
                "error": true,
                "exitCode": 2,
                "diff": "",
                "agent": "codex"
            })]
        );
    }

    #[test]
    fn web_search_web_fetch_and_mcp_fallback_start_and_inline_images() {
        let mut driver = CodexDriver::new();

        // Completed-only web_search synthesizes tool_start via fallbackStart and formats Links JSON.
        let ws = json!({
            "type": "item.completed",
            "item": {
                "id": "ws_1",
                "type": "web_search",
                "action": { "type": "search", "queries": ["rust serde"] },
                "results": [
                    { "title": "\x1b[1mSerde\x1b[0m   Docs", "url": "https://serde.rs/guide" },
                    { "title": "", "url": "https://docs.rs/serde" },
                    { "title": "dup", "url": "https://serde.rs/guide" },
                    { "title": "bad", "url": "https://user:pass@evil.example/" }
                ]
            }
        })
        .to_string();
        let ws_events: Vec<Value> = driver
            .feed_stdout(&ws)
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                _ => None,
            })
            .collect();
        assert_eq!(ws_events.len(), 2);
        assert_eq!(ws_events[0]["type"], "tool_start");
        assert_eq!(ws_events[0]["name"], "web_search");
        assert_eq!(ws_events[0]["command"], "rust serde");
        assert_eq!(ws_events[1]["type"], "tool_end");
        assert_eq!(
            ws_events[1]["output"],
            r#"Links: [{"title":"Serde Docs","url":"https://serde.rs/guide"},{"title":"docs.rs","url":"https://docs.rs/serde"}]"#
        );

        // open_page maps to web_fetch.
        let wf = json!({
            "type": "item.completed",
            "item": {
                "id": "wf_1",
                "type": "web_search",
                "action": { "type": "findInPage", "url": "https://serde.rs", "pattern": "Serialize" }
            }
        })
        .to_string();
        let wf_events: Vec<Value> = driver
            .feed_stdout(&wf)
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                _ => None,
            })
            .collect();
        assert_eq!(wf_events[0]["name"], "web_fetch");
        assert_eq!(wf_events[1]["output"], "https://serde.rs\nFind: Serialize");

        // MCP tool call with inline image and fallbackStart.
        let mcp = json!({
            "type": "item.completed",
            "item": {
                "id": "mcp_1",
                "type": "mcp_tool_call",
                "server": "blender",
                "tool": "render",
                "arguments": { "path": "scene.blend" },
                "result": {
                    "content": [
                        { "type": "text", "text": "Rendered" },
                        { "type": "image", "mimeType": "image/PNG", "data": "iVBORw0KGgo=" }
                    ]
                }
            }
        })
        .to_string();
        let mcp_events: Vec<Value> = driver
            .feed_stdout(&mcp)
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                _ => None,
            })
            .collect();
        assert_eq!(mcp_events.len(), 2);
        assert_eq!(mcp_events[0]["name"], "mcp__blender__render");
        assert_eq!(mcp_events[0]["command"], "scene.blend");
        assert_eq!(mcp_events[1]["output"], "Rendered");
        assert_eq!(
            mcp_events[1]["images"],
            json!([{ "mime": "image/png", "data": "iVBORw0KGgo=" }])
        );
    }

    #[test]
    fn todo_list_image_view_image_gen_collab_plan_and_file_change() {
        let mut driver = CodexDriver::new();

        // todo_list
        let todo = json!({
            "type": "item.completed",
            "item": {
                "id": "td_1",
                "type": "todo_list",
                "items": [
                    { "text": "Build", "completed": true },
                    { "text": "Test", "completed": false }
                ]
            }
        })
        .to_string();
        let evs: Vec<Value> = driver
            .feed_stdout(&todo)
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                _ => None,
            })
            .collect();
        assert_eq!(
            evs[0],
            json!({
                "type": "tool_start",
                "toolId": "td_1",
                "name": "update_plan",
                "command": "Test (2/2)",
                "output": "✓ Build\n○ Test",
                "done": true,
                "update": true,
                "agent": "codex"
            })
        );

        // image_view
        let iv = json!({
            "type": "item.completed",
            "item": { "id": "iv_1", "type": "image_view", "path": "shot.png" }
        })
        .to_string();
        let evs: Vec<Value> = driver
            .feed_stdout(&iv)
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                _ => None,
            })
            .collect();
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0]["name"], "view_file");
        assert_eq!(evs[0]["file"], "shot.png");

        // image_generation with base64 JPEG
        let b64 = format!("/9j/{}", "A".repeat(220));
        let ig = json!({
            "type": "item.completed",
            "item": { "id": "ig_1", "type": "image_generation", "prompt": "a cat", "result": b64 }
        })
        .to_string();
        let evs: Vec<Value> = driver
            .feed_stdout(&ig)
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                _ => None,
            })
            .collect();
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0]["name"], "generate_image");
        assert_eq!(evs[0]["imageGen"], true);
        assert_eq!(evs[1]["images"][0]["mediaType"], "image/jpeg");

        // collab_tool_call
        let collab = json!({
            "type": "item.completed",
            "item": {
                "id": "co_1",
                "type": "collab_tool_call",
                "tool": "spawn_agent",
                "prompt": "Check logs\nline 2",
                "agentsStates": {
                    "abcdef123456": { "name": "Worker", "status": "completed", "message": "All green" }
                }
            }
        })
        .to_string();
        let evs: Vec<Value> = driver
            .feed_stdout(&collab)
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                _ => None,
            })
            .collect();
        assert_eq!(evs[0]["name"], "invoke_subagent");
        assert_eq!(evs[0]["command"], "Check logs");
        let rows: Value = serde_json::from_str(evs[1]["output"].as_str().unwrap()).unwrap();
        assert_eq!(
            rows,
            json!([{ "id": "abcdef12", "role": "Worker", "status": "completed", "summary": "All green" }])
        );

        // plan
        let plan = json!({
            "type": "item.completed",
            "item": { "id": "pl_1", "type": "plan", "text": "1. Do X" }
        })
        .to_string();
        let evs: Vec<Value> = driver
            .feed_stdout(&plan)
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                _ => None,
            })
            .collect();
        assert_eq!(evs[0]["name"], "EnterPlanMode");
        assert_eq!(evs[1]["output"], "1. Do X");

        // file_change with inline unified diff
        let fc = json!({
            "type": "item.completed",
            "item": {
                "id": "fc_1",
                "type": "file_change",
                "changes": [
                    { "path": "src/app.rs", "kind": "update", "diff": "--- a/src/app.rs\n+++ b/src/app.rs\n-old\n+new" }
                ]
            }
        })
        .to_string();
        let evs: Vec<Value> = driver
            .feed_stdout(&fc)
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                _ => None,
            })
            .collect();
        assert_eq!(evs[0]["name"], "edit");
        assert_eq!(evs[0]["file"], "edited app.rs");
        assert_eq!(evs[0]["done"], true);
        assert_eq!(evs[0]["diff"], "-old\n+new");
    }

    #[test]
    fn app_server_normalization_covers_all_methods_and_exited_review_fallback() {
        let mut norm = CodexNormalizer::default();
        norm.reset_for_turn("", false);

        // mcpServer/startupStatus/updated (failed vs ready)
        assert!(normalize_app_server_notification(
            "mcpServer/startupStatus/updated",
            &json!({ "status": "ready", "name": "ok" })
        )
        .is_none());
        let failed = normalize_app_server_notification(
            "mcpServer/startupStatus/updated",
            &json!({ "status": "failed", "name": "gh", "failureReason": "reauthenticationRequired" }),
        )
        .unwrap();
        let ev = serde_json::to_value(norm.dispatch(failed).pop().unwrap()).unwrap();
        assert_eq!(
            ev,
            json!({
                "type": "provider_notice",
                "agent": "codex",
                "text": "Codex could not start MCP server gh. Sign in to the server again.",
                "detail": 4,
                "warning": true
            })
        );

        // outputDelta strips VT sequences
        let delta_ev = normalize_app_server_notification(
            "item/commandExecution/outputDelta",
            &json!({ "itemId": "c1", "delta": "\x1b[32mPASS\x1b[0m\n" }),
        )
        .unwrap();
        let ev = serde_json::to_value(norm.dispatch(delta_ev).pop().unwrap()).unwrap();
        assert_eq!(
            ev,
            json!({
                "type": "tool_progress",
                "toolId": "c1",
                "output": "PASS\n",
                "append": true,
                "agent": "codex"
            })
        );

        // exitedReviewMode fallback emits when no text yet, suppressed after text streams
        let rev = normalize_app_server_notification(
            "item/completed",
            &json!({ "item": { "type": "exitedReviewMode", "review": "LGTM" } }),
        )
        .unwrap();
        let evs = norm.dispatch(rev.clone());
        assert_eq!(evs.len(), 1);
        assert_eq!(serde_json::to_value(&evs[0]).unwrap()["text"], "LGTM");
        // Second time: had_text is now true, so fallback is suppressed!
        assert!(norm.dispatch(rev).is_empty());

        // All 6 approval methods + question method
        for method in APP_SERVER_APPROVAL_METHODS {
            let n = normalize_app_server_request(
                &JsonRpcId::Number(1),
                method,
                &json!({ "command": ["git", "status"], "serverName": "srv", "grantRoot": "a.txt" }),
            )
            .expect(method);
            let v = serde_json::to_value(&n.event).unwrap();
            assert_eq!(v["type"], "approval_required");
            assert_eq!(v["actionId"], "1");
            assert_eq!(v["canAlwaysAllow"], true);
        }
    }

    #[test]
    fn codex_driver_spawn_spec_matches_permission_modes() {
        let req = DriverTurnRequest {
            chat_id: "c1".into(),
            turn_id: None,
            cmd: StartTurnCommand {
                agent: "codex".into(),
                prompt: "hi".into(),
                cwd: "/tmp".into(),
                attachments: vec![],
                attachments_dir: None,
                knowledge_dirs: vec![],
                model: Some("gpt-6.1-sol".into()),
                effort: Some("high".into()),
                resume: None,
                fresh_prompt: None,
                permission_mode: Some(PermissionMode::Auto),
                interactive: Some(true),
                plan_mode: None,
                session_name: None,
                compact: None,
                auto_compact: None,
                keep_agy_warm: None,
                agy_idle_ms: None,
                codex_idle_ms: None,
                prompt_reactions: None,
                codex_command: None,
                codex_command_args: vec![],
                acp_command: None,
                acp_command_args: vec![],
                acp_client_capabilities: None,
                attempt: None,
                account_id: None,
                env: BTreeMap::new(),
                binary_path: Some("/usr/bin/codex".into()),
                agy_home: None,
                session_dir: None,
                workspace_roots: None,
            },
        };
        let spec = CodexDriver::spawn_spec(&req);
        assert_eq!(spec.command, "/usr/bin/codex");
        assert!(spec.args.contains(&"--approve-for-me".to_owned()));
        assert!(spec.args.contains(&"workspace-write".to_owned()));
        assert!(spec
            .args
            .contains(&"approvals_reviewer=\"auto_review\"".to_owned()));
        assert_eq!(spec.input, "hi\n");

        let cloud = CodexDriver::cloud_spawn_spec(&req);
        assert_eq!(
            cloud.args.join(" "),
            "exec --cloud --json -m gpt-6.1-sol --effort high -"
        );
        assert_eq!(cloud.input, "hi\n");
    }

    #[test]
    fn collab_agent_tool_call_multi_agent_lifecycle_and_child_thread_routing() {
        let mut driver = CodexDriver::new();
        let collect = |actions: Vec<DriverAction>| -> Vec<Value> {
            actions
                .into_iter()
                .filter_map(|a| match a {
                    DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                    _ => None,
                })
                .collect()
        };

        // Parent thread starts
        let _ = driver.feed_stdout(
            &json!({ "__appServer": true, "method": "thread/started", "params": { "thread": { "id": "parent-thread" } } }).to_string(),
        );

        // spawnAgent with two receiver threads
        let spawn_evs = collect(
            driver.feed_stdout(
                &json!({
                    "__appServer": true,
                    "method": "item/started",
                    "params": {
                        "threadId": "parent-thread",
                        "item": {
                            "id": "co_spawn",
                            "type": "collabAgentToolCall",
                            "tool": "spawnAgent",
                            "agentNickname": "Researcher",
                            "agentType": "explorer",
                            "prompt": "Inspect auth middleware",
                            "receiverThreadIds": ["child-1", "child-2"]
                        }
                    }
                })
                .to_string(),
            ),
        );
        let starts: Vec<&Value> = spawn_evs
            .iter()
            .filter(|e| e["type"] == "subagent_start")
            .collect();
        assert_eq!(starts.len(), 2);
        assert_eq!(starts[0]["id"], "child-1");
        assert_eq!(starts[0]["description"], "Researcher");
        assert_eq!(starts[0]["subagentType"], "explorer");
        assert_eq!(starts[0]["prompt"], "Inspect auth middleware");
        assert_eq!(starts[0]["background"], true);
        assert_eq!(starts[0]["agent"], "codex");
        assert_eq!(starts[1]["id"], "child-2");

        // Child thread notifications route to subagent_event and never leak into main reply
        let child_delta = collect(
            driver.feed_stdout(
                &json!({
                    "__appServer": true,
                    "method": "item/agentMessage/delta",
                    "params": { "threadId": "child-1", "delta": "Checking JWT parser" }
                })
                .to_string(),
            ),
        );
        assert_eq!(child_delta.len(), 1);
        assert_eq!(child_delta[0]["type"], "subagent_event");
        assert_eq!(child_delta[0]["id"], "child-1");
        assert_eq!(child_delta[0]["event"]["type"], "delta");
        assert_eq!(child_delta[0]["event"]["text"], "Checking JWT parser");

        let child_tool = collect(
            driver.feed_stdout(
                &json!({
                    "__appServer": true,
                    "method": "item/started",
                    "params": {
                        "threadId": "child-1",
                        "item": { "id": "cmd-c1", "type": "commandExecution", "command": "rg jwt" }
                    }
                })
                .to_string(),
            ),
        );
        assert_eq!(child_tool.len(), 1);
        assert_eq!(child_tool[0]["type"], "subagent_event");
        assert_eq!(child_tool[0]["id"], "child-1");
        assert_eq!(child_tool[0]["event"]["type"], "tool_start");
        assert_eq!(child_tool[0]["event"]["name"], "bash");

        // sendInput emits subagent_event task on target child
        let input_evs = collect(
            driver.feed_stdout(
                &json!({
                    "__appServer": true,
                    "method": "item/completed",
                    "params": {
                        "threadId": "parent-thread",
                        "item": {
                            "id": "co_input",
                            "type": "collabAgentToolCall",
                            "tool": "sendInput",
                            "prompt": "Also check refresh tokens",
                            "receiverThreadIds": ["child-1"]
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert!(input_evs.iter().any(|e| e["type"] == "subagent_event"
            && e["id"] == "child-1"
            && e["event"]["type"] == "task"
            && e["event"]["text"] == "Also check refresh tokens"));

        // wait with agentsStates covers inProgress, completed, failed
        let wait_evs = collect(
            driver.feed_stdout(
                &json!({
                    "__appServer": true,
                    "method": "item/completed",
                    "params": {
                        "threadId": "parent-thread",
                        "item": {
                            "id": "co_wait",
                            "type": "collabAgentToolCall",
                            "tool": "wait",
                            "agentsStates": {
                                "child-1": { "status": "completed", "message": "Auth looks solid" },
                                "child-2": { "status": "failed", "message": "Timeout reading log" },
                                "child-3": { "name": "Tester", "status": "inProgress", "message": "Running suite" }
                            }
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert!(wait_evs.iter().any(|e| e["type"] == "subagent_end"
            && e["id"] == "child-1"
            && e["output"] == "Auth looks solid"
            && e["error"] == false
            && e["launched"] == false));
        assert!(wait_evs.iter().any(|e| e["type"] == "subagent_status"
            && e["id"] == "child-1"
            && e["status"] == "completed"));
        assert!(wait_evs.iter().any(|e| e["type"] == "subagent_end"
            && e["id"] == "child-2"
            && e["output"] == "Timeout reading log"
            && e["error"] == true));
        assert!(wait_evs.iter().any(|e| e["type"] == "subagent_status"
            && e["id"] == "child-2"
            && e["status"] == "failed"));
        assert!(wait_evs.iter().any(|e| e["type"] == "subagent_start"
            && e["id"] == "child-3"
            && e["description"] == "Tester"));
        assert!(wait_evs.iter().any(|e| e["type"] == "subagent_event"
            && e["id"] == "child-3"
            && e["event"]["type"] == "notice"
            && e["event"]["text"] == "Running suite"));

        // closeAgent emits subagent_status("stopped")
        let close_evs = collect(
            driver.feed_stdout(
                &json!({
                    "__appServer": true,
                    "method": "item/completed",
                    "params": {
                        "threadId": "parent-thread",
                        "item": {
                            "id": "co_close",
                            "type": "collabAgentToolCall",
                            "tool": "closeAgent",
                            "receiverThreadIds": ["child-3"]
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert!(close_evs.iter().any(|e| e["type"] == "subagent_status"
            && e["id"] == "child-3"
            && e["status"] == "stopped"));
    }
}
