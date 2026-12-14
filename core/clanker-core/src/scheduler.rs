//! Durable `Scheduler` queue & due-task evaluator (CORE-01 Tier 2).
//!
//! Mirrors `extensions/chat/lib/scheduler-queue.js` persistence and dispatch-readiness semantics
//! so both the VS Code extension host, `clankerd`, and the standalone GPUI app share one atomic
//! schedule store and deterministic due-evaluation engine.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use clanker_protocol::{
    SchedulerEvaluateParams, SchedulerEvaluateResult, SchedulerListResult, SchedulerRemoveResult,
    SchedulerUpsertResult,
};
use serde_json::{json, Value};

use crate::chat_store::write_json_atomic;
use crate::cost::parse_iso_timestamp_ms;

const ACTIVE_STATUSES: [&str; 3] = ["pending", "dispatched", "interrupted"];

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn load_tasks(file: &Path) -> io::Result<Vec<Value>> {
    if !file.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "scheduler file path must be absolute",
        ));
    }
    let raw = match fs::read_to_string(file) {
        Ok(r) => r,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err),
    };
    let parsed: Value = serde_json::from_str(&raw)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    Ok(parsed.as_array().cloned().unwrap_or_default())
}

pub fn save_tasks(file: &Path, tasks: &[Value]) -> io::Result<()> {
    if !file.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "scheduler file path must be absolute",
        ));
    }
    write_json_atomic(file, &Value::Array(tasks.to_vec()))
}

pub fn list_tasks(file: &Path) -> io::Result<SchedulerListResult> {
    Ok(SchedulerListResult {
        tasks: load_tasks(file)?,
    })
}

pub fn upsert_task(file: &Path, task: Value) -> io::Result<SchedulerUpsertResult> {
    let id = task
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "task must have non-empty `id`")
        })?
        .to_owned();
    let mut tasks = load_tasks(file)?;
    if let Some(existing) = tasks
        .iter_mut()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(id.as_str()))
    {
        *existing = task.clone();
    } else {
        tasks.push(task.clone());
    }
    save_tasks(file, &tasks)?;
    Ok(SchedulerUpsertResult {
        task,
        total: tasks.len(),
    })
}

pub fn remove_task(file: &Path, id: &str) -> io::Result<SchedulerRemoveResult> {
    let mut tasks = load_tasks(file)?;
    let before = tasks.len();
    tasks.retain(|t| t.get("id").and_then(Value::as_str) != Some(id));
    let removed = tasks.len() != before;
    if removed {
        save_tasks(file, &tasks)?;
    }
    Ok(SchedulerRemoveResult {
        removed,
        total: tasks.len(),
    })
}

fn task_agent(task: &Value) -> &str {
    task.get("resetAgent")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or_else(|| task.get("model").and_then(Value::as_str))
        .unwrap_or("")
}

/// Pure deterministic check matching `extensions/chat/lib/scheduler-queue.js` `isDue`.
pub fn is_task_due(
    task: &Value,
    now: i64,
    reset_agents: &HashSet<&str>,
    exhausted_agents: &HashSet<&str>,
) -> bool {
    if task.get("status").and_then(Value::as_str) != Some("pending") {
        return false;
    }
    if task
        .get("editing")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return false;
    }
    if let Some(retry_after) = task
        .get("retryAfter")
        .and_then(Value::as_str)
        .and_then(parse_iso_timestamp_ms)
    {
        if now < retry_after {
            return false;
        }
    }
    let trigger = task
        .get("dispatchTrigger")
        .and_then(Value::as_str)
        .unwrap_or("");
    match trigger {
        "fixed-time" => task
            .get("dispatchTime")
            .and_then(Value::as_str)
            .and_then(parse_iso_timestamp_ms)
            .is_some_and(|t| now >= t),
        "quota-reset" => {
            let agent = task_agent(task);
            if !agent.is_empty() && exhausted_agents.contains(agent) {
                return false;
            }
            if let Some(not_before) = task
                .get("notBefore")
                .and_then(Value::as_str)
                .and_then(parse_iso_timestamp_ms)
            {
                if now < not_before && !reset_agents.contains(agent) {
                    return false;
                }
            }
            reset_agents.contains(agent)
                || task
                    .get("notBefore")
                    .and_then(Value::as_str)
                    .and_then(parse_iso_timestamp_ms)
                    .is_some_and(|t| now >= t)
        }
        _ => false,
    }
}

/// Computes the next repeating run (`{ nextDispatchMs, nextRun }`) if within `maxRuns` & `expiresAt`.
pub fn next_recurrence(task: &Value, now: i64) -> Option<(i64, u64)> {
    let rec = task.get("recurrence")?.as_object()?;
    let every_min = rec.get("everyMinutes")?.as_f64()?;
    if !every_min.is_finite() || every_min < 1.0 {
        return None;
    }
    let max_runs = rec.get("maxRuns").and_then(Value::as_u64).unwrap_or(24);
    let current_run = rec.get("run").and_then(Value::as_u64).unwrap_or(1);
    let next_run = current_run.saturating_add(1);
    if next_run > max_runs {
        return None;
    }
    let base_ms = task
        .get("dispatchTime")
        .and_then(Value::as_str)
        .and_then(parse_iso_timestamp_ms)
        .unwrap_or(now);
    let step_ms = (every_min * 60_000.0).round() as i64;
    if step_ms <= 0 {
        return None;
    }
    let mut next_ms = base_ms.saturating_add(step_ms);
    if next_ms <= now {
        let skipped = (now.saturating_sub(base_ms) / step_ms)
            .max(0)
            .saturating_add(1);
        next_ms = base_ms.saturating_add(skipped.saturating_mul(step_ms));
    }
    if let Some(exp_ms) = rec
        .get("expiresAt")
        .and_then(Value::as_str)
        .and_then(parse_iso_timestamp_ms)
    {
        if next_ms > exp_ms {
            return None;
        }
    }
    Some((next_ms, next_run))
}

fn task_sort_key(task: &Value) -> (u8, i64, i64) {
    let is_continue = task
        .get("fromLimit")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || task.get("manual").and_then(Value::as_bool).unwrap_or(false);
    let prio = if is_continue { 0 } else { 1 };
    let target_ms = task
        .get("dispatchTime")
        .or_else(|| task.get("notBefore"))
        .and_then(Value::as_str)
        .and_then(parse_iso_timestamp_ms)
        .unwrap_or(i64::MAX);
    let created_ms = task
        .get("createdAt")
        .and_then(Value::as_str)
        .and_then(parse_iso_timestamp_ms)
        .unwrap_or(i64::MAX);
    (prio, target_ms, created_ms)
}

pub fn evaluate_tasks(
    tasks: &[Value],
    now: i64,
    reset_agents: &[String],
    exhausted_agents: &[String],
) -> SchedulerEvaluateResult {
    let reset_set: HashSet<&str> = reset_agents.iter().map(String::as_str).collect();
    let exhausted_set: HashSet<&str> = exhausted_agents.iter().map(String::as_str).collect();

    let mut due = Vec::new();
    let mut waiting = Vec::new();
    let mut active_count = 0usize;
    let mut interrupted_count = 0usize;

    for task in tasks {
        let status = task.get("status").and_then(Value::as_str).unwrap_or("");
        if ACTIVE_STATUSES.contains(&status) {
            active_count += 1;
        }
        if status == "interrupted" {
            interrupted_count += 1;
        }
        if status != "pending" {
            continue;
        }
        if is_task_due(task, now, &reset_set, &exhausted_set) {
            due.push(task.clone());
        } else {
            waiting.push(task.clone());
        }
    }

    due.sort_by_key(task_sort_key);
    waiting.sort_by_key(task_sort_key);

    SchedulerEvaluateResult {
        due,
        waiting,
        active_count,
        interrupted_count,
    }
}

pub fn evaluate_file(params: &SchedulerEvaluateParams) -> io::Result<SchedulerEvaluateResult> {
    let tasks = load_tasks(Path::new(&params.file))?;
    let now = params.now.unwrap_or_else(now_ms);
    Ok(evaluate_tasks(
        &tasks,
        now,
        &params.reset_agents,
        &params.exhausted_agents,
    ))
}

/// Helper for tests / diagnostics / remote gateway to build a status snapshot JSON,
/// excluding any tasks whose `projectId` is in `exclude_project_ids`.
pub fn queue_snapshot_filtered_json(file: &Path, exclude_project_ids: &HashSet<String>) -> Value {
    match load_tasks(file) {
        Ok(tasks) => {
            let visible: Vec<Value> = if exclude_project_ids.is_empty() {
                tasks
            } else {
                tasks
                    .into_iter()
                    .filter(|t| {
                        !t.get("projectId")
                            .and_then(Value::as_str)
                            .is_some_and(|pid| exclude_project_ids.contains(pid))
                    })
                    .collect()
            };
            let eval = evaluate_tasks(&visible, now_ms(), &[], &[]);
            json!({
                "total": visible.len(),
                "active": eval.active_count,
                "interrupted": eval.interrupted_count,
                "due": eval.due.len(),
                "tasks": visible,
            })
        }
        Err(_) => json!({ "total": 0, "active": 0, "interrupted": 0, "due": 0, "tasks": [] }),
    }
}

/// Helper for tests / diagnostics to build a minimal status snapshot JSON.
pub fn queue_snapshot_json(file: &Path) -> Value {
    queue_snapshot_filtered_json(file, &HashSet::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_fixed_time_quota_reset_backoff_and_recurrence() {
        let now = parse_iso_timestamp_ms("2026-12-14T12:00:00Z").unwrap();
        let t_due = json!({
            "id": "t1",
            "model": "claude",
            "prompt": "Run tests",
            "dispatchTrigger": "fixed-time",
            "dispatchTime": "2026-12-14T11:55:00Z",
            "status": "pending",
            "recurrence": { "everyMinutes": 15, "maxRuns": 3, "run": 1, "expiresAt": "2026-12-14T13:00:00Z" }
        });
        let t_future = json!({
            "id": "t2",
            "model": "codex",
            "prompt": "Later",
            "dispatchTrigger": "fixed-time",
            "dispatchTime": "2026-12-14T12:30:00Z",
            "status": "pending"
        });
        let t_quota = json!({
            "id": "t3",
            "model": "gemini",
            "prompt": "Continue",
            "dispatchTrigger": "quota-reset",
            "notBefore": "2026-12-14T13:00:00Z",
            "fromLimit": true,
            "status": "pending"
        });
        let t_backoff = json!({
            "id": "t4",
            "model": "claude",
            "prompt": "Backoff",
            "dispatchTrigger": "fixed-time",
            "dispatchTime": "2026-12-14T11:00:00Z",
            "retryAfter": "2026-12-14T12:05:00Z",
            "status": "pending"
        });

        let eval1 = evaluate_tasks(
            &[
                t_due.clone(),
                t_future.clone(),
                t_quota.clone(),
                t_backoff.clone(),
            ],
            now,
            &[],
            &[],
        );
        assert_eq!(eval1.due.len(), 1);
        assert_eq!(eval1.due[0]["id"], "t1");
        assert_eq!(eval1.waiting.len(), 3);

        // When gemini resets, t3 (fromLimit=true) becomes due and sorts ahead of t1!
        let eval2 = evaluate_tasks(
            &[t_due.clone(), t_future, t_quota, t_backoff],
            now,
            &["gemini".into()],
            &[],
        );
        assert_eq!(eval2.due.len(), 2);
        assert_eq!(eval2.due[0]["id"], "t3");
        assert_eq!(eval2.due[1]["id"], "t1");

        // Recurrence advances past `now` and respects maxRuns
        let (next_ms, next_run) = next_recurrence(&t_due, now).unwrap();
        assert_eq!(next_run, 2);
        assert!(next_ms > now);
    }

    #[test]
    fn atomic_upsert_list_remove_round_trip() {
        let dir = std::env::temp_dir().join(format!(
            "clanker-sched-test-{}-{}",
            std::process::id(),
            now_ms()
        ));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("scheduler-queue.json");

        let up = upsert_task(
            &file,
            json!({ "id": "s1", "model": "claude", "prompt": "hi", "dispatchTrigger": "fixed-time", "dispatchTime": "2026-12-14T12:00:00Z", "status": "pending" }),
        )
        .unwrap();
        assert_eq!(up.total, 1);
        assert_eq!(list_tasks(&file).unwrap().tasks.len(), 1);

        let rm = remove_task(&file, "s1").unwrap();
        assert!(rm.removed);
        assert_eq!(rm.total, 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
