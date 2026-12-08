use clanker_core::routine_reducer::{
    create_run_state, reduce_routine, Effect, Routine, RoutineEvent, RoutineMessage, RoutineRun,
    RunOptions, RunStatus, Timestamp,
};
use serde_json::{json, Value};

const IR: &str = include_str!("../../protocol/fixtures/routine/slice2-sample.expected.json");

#[test]
fn slice2_matches_the_js_reducer_golden_trace() {
    // The effect order and final snapshot were recorded from ai-chat-panel/lib/routine-reducer.js.
    let golden: Value =
        serde_json::from_str(include_str!("fixtures/slice2-reducer.expected.json")).unwrap();
    let raw_ir: Value = serde_json::from_str(IR).unwrap();
    let routine: Routine = serde_json::from_value(raw_ir.clone()).unwrap();
    assert_eq!(serde_json::to_value(&routine).unwrap(), raw_ir);

    let mut run = create_run_state(
        "slice2",
        routine,
        "parent",
        RunOptions {
            project_id: Some("project".into()),
            repo_root: Some("/repo".into()),
            now: Timestamp::Millis(1000),
            ..Default::default()
        },
    );
    for transition in golden["transitions"].as_array().unwrap() {
        let event: RoutineEvent = serde_json::from_value(transition["event"].clone()).unwrap();
        let kind = transition["event"]["type"].as_str().unwrap();
        let result = reduce_routine(&run, event);
        assert_eq!(
            serde_json::to_value(&result.effects).unwrap(),
            transition["effects"],
            "{kind}"
        );
        assert_eq!(
            serde_json::to_value(result.state.status).unwrap(),
            transition["status"],
            "{kind}"
        );
        run = serde_json::from_value(serde_json::to_value(&result.state).unwrap()).unwrap();
        assert_eq!(run, result.state);
    }
    let raw_run = serde_json::to_value(&run).unwrap();
    assert_eq!(raw_run["routine"], raw_ir);
    let mut final_run = raw_run.as_object().unwrap().clone();
    final_run.remove("routine");
    assert_eq!(Value::Object(final_run), golden["state"]);
    assert_eq!(run.status, RunStatus::Done);

    for wire in [
        json!({"type": "routineSnapshot", "chatId": "parent", "run": raw_run}),
        json!({"type": "routinePatch", "runId": "slice2", "patch": {"conflict": null, "error": null, "currentStepIndex": 3, "extraField": 4}}),
        json!({"type": "routineAction", "action": "approveTrust", "runId": "slice2", "rememberTrust": false}),
    ] {
        let message: RoutineMessage = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(message).unwrap(), wire);
    }
}

fn event(run: &mut RoutineRun, value: Value) -> Option<Effect> {
    let next = reduce_routine(run, serde_json::from_value(value).unwrap());
    *run = next.state;
    next.effects.into_iter().next()
}

#[test]
fn turn_and_split_caps_survive_quota_pause_and_iso_timestamp_reload() {
    let routine: Routine = serde_json::from_value(json!({
        "version": 1, "id": "test", "title": "Test", "defaults": {"maxParallel": 1, "maxTurns": 2, "maxWallMinutes": 1},
        "steps": [
            {"kind": "turn", "id": "first", "title": "First", "prompt": "First"},
            {"kind": "split", "id": "split", "title": "Split", "lanes": [
                {"id": "a", "title": "A", "prompt": "A"},
                {"id": "b", "title": "B", "prompt": "B"}
            ]}
        ]
    })).unwrap();
    let mut run = create_run_state("cap", routine.clone(), "parent", RunOptions::default());
    event(
        &mut run,
        json!({"type":"START", "now":"2026-01-01T01:00:00.500+01:00"}),
    );
    event(&mut run, json!({"type":"QUOTA_HOLD", "agent":"codex"}));
    assert_eq!(run.status, RunStatus::WaitingQuota);
    event(&mut run, json!({"type":"CRASH_RECONCILE"}));
    assert_eq!(run.status, RunStatus::Paused);
    assert!(matches!(
        event(
            &mut run,
            json!({"type":"RESUME", "now":"2026-01-01T00:01:00.500Z"})
        ),
        Some(Effect::StopActiveLanes { .. })
    ));
    assert_eq!(run.status, RunStatus::Capped);
    assert_eq!(
        run.end_reason.as_deref(),
        Some("Wall-clock cap reached (1 min).")
    );

    let mut run = create_run_state("cap", routine, "parent", RunOptions::default());
    event(&mut run, json!({"type":"START", "now":-1}));
    assert_eq!(run.started_at.as_deref(), Some("1969-12-31T23:59:59.999Z"));
    event(&mut run, json!({"type":"LANE_TURN_DONE", "laneId":"first"}));
    assert!(matches!(
        event(&mut run, json!({"type":"LANE_FILES_VERIFIED", "laneId":"first", "ok":true})),
        Some(Effect::DispatchTurn { lane_id, .. }) if lane_id == "a"
    ));
    event(&mut run, json!({"type":"LANE_TURN_DONE", "laneId":"a"}));
    event(
        &mut run,
        json!({"type":"LANE_FILES_VERIFIED", "laneId":"a", "ok":true}),
    );
    assert_eq!(run.counters.turns_dispatched, 2);
    assert_eq!(run.status, RunStatus::Capped);
    assert_eq!(
        run.end_reason.as_deref(),
        Some("Turn cap reached (2 turns).")
    );
}
