//! Differential test CLI for `clanker_core::routine_reducer`.
//!
//! Reads JSON on stdin:
//! - Either a single trace object:
//!   `{ "routine": ..., "actions": [...], "runId"?: ..., "parentChatId"?: ..., "projectId"?: ..., "repoRoot"?: ..., "gateTrustApproved"?: ..., "now"?: ... }`
//! - Or a JSON array of trace objects: `[ { ... }, ... ]`
//!
//! Writes JSON on stdout:
//! - For a single trace object: `{ "state": <RoutineRun>, "stepEffects": [[<Effect>, ...], ...] }`
//! - For a JSON array: `[ { "state": ..., "stepEffects": ... }, ... ]`

use std::io::{self, Read, Write};

use clanker_core::routine_reducer::{
    create_run_state, reduce_routine, Effect, Routine, RoutineEvent, RoutineRun, RunOptions,
    Timestamp,
};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TraceInput {
    #[serde(default = "default_run_id")]
    run_id: String,
    #[serde(default = "default_parent_chat_id")]
    parent_chat_id: String,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    repo_root: Option<String>,
    #[serde(default)]
    gate_trust_approved: bool,
    #[serde(default)]
    now: Timestamp,
    routine: Routine,
    #[serde(default)]
    actions: Vec<RoutineEvent>,
}

fn default_run_id() -> String {
    "diff-run".to_owned()
}

fn default_parent_chat_id() -> String {
    "diff-parent".to_owned()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TraceOutput {
    state: RoutineRun,
    step_effects: Vec<Vec<Effect>>,
}

fn run_trace(input: TraceInput) -> TraceOutput {
    let mut state = create_run_state(
        input.run_id,
        input.routine,
        input.parent_chat_id,
        RunOptions {
            project_id: input.project_id,
            repo_root: input.repo_root,
            gate_trust_approved: input.gate_trust_approved,
            now: input.now,
        },
    );
    let mut step_effects = Vec::with_capacity(input.actions.len());
    for action in input.actions {
        let tr = reduce_routine(&state, action);
        state = tr.state;
        step_effects.push(tr.effects);
    }
    TraceOutput {
        state,
        step_effects,
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut raw = String::new();
    io::stdin().read_to_string(&mut raw)?;
    let trimmed = raw.trim();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    if trimmed.starts_with('[') {
        let inputs: Vec<TraceInput> = serde_json::from_str(trimmed)?;
        let outputs: Vec<TraceOutput> = inputs.into_iter().map(run_trace).collect();
        serde_json::to_writer(&mut out, &outputs)?;
    } else {
        let input: TraceInput = serde_json::from_str(trimmed)?;
        let output = run_trace(input);
        serde_json::to_writer(&mut out, &output)?;
    }
    out.write_all(b"\n")?;
    out.flush()?;
    Ok(())
}
