use std::collections::HashSet;

use clanker_core::chat_run::{ChatRun, Command, QueueError, QueueHead, QueuedTurn, TurnOutcome};
use clanker_core::routine_reducer::{
    create_run_state, reduce_routine, Effect, EventKind, Routine, RoutineEvent, RunOptions,
    RunStatus, Timestamp, WorktreeRef,
};
use proptest::prelude::*;
use serde_json::json;

fn make_turn(id: &str, text: &str, priority: bool, attachments: Vec<String>) -> QueuedTurn {
    QueuedTurn {
        id: id.to_owned(),
        text: text.to_owned(),
        model_id: Some("claude".to_owned()),
        attachments,
        scheduled: false,
        priority,
        restart_recovery: false,
        verify: false,
        plan_mode: false,
        metadata: Default::default(),
    }
}

fn gate_routine() -> Routine {
    serde_json::from_value(json!({
        "version": 1,
        "id": "prop-routine",
        "title": "Prop Routine",
        "sourcePath": null,
        "baseBranch": "main",
        "stagingBranch": null,
        "defaults": {
            "model": "claude",
            "maxTurns": 4,
            "maxRetries": 2,
            "maxParallel": 2
        },
        "schedule": null,
        "steps": [
            {
                "id": "work",
                "kind": "turn",
                "title": "Build",
                "model": null,
                "retries": null,
                "timeoutMinutes": null,
                "prompt": "Implement feature",
                "promptFile": null
            },
            {
                "id": "verify",
                "kind": "gate",
                "title": "Checks",
                "commands": ["npm run check"],
                "retries": null,
                "timeoutMinutes": null
            }
        ]
    }))
    .expect("valid routine fixture")
}

#[test]
fn chat_run_attachment_only_edit_and_priority_after_recovery_do_not_deadlock() {
    let mut state = ChatRun::new("chat-1", "/tmp/repo");
    state = state
        .apply(Command::Enqueue(make_turn("t1", "initial", false, vec![])))
        .unwrap()
        .state;
    state = state.apply(Command::BeginEdit("t1".into())).unwrap().state;
    state = state
        .apply(Command::SaveEdit {
            id: "t1".into(),
            text: "   ".into(),
            model_id: None,
            attachments: vec!["diagram.png".into()],
        })
        .unwrap()
        .state;
    let ticket = state
        .next_start()
        .expect("attachment-only edited turn must be dispatchable");
    assert_eq!(ticket.head(), &QueueHead::Turn("t1".into()));

    // CrashReconcile inserts a restart_recovery turn at index 0; a priority turn behind it must still bypass pause.
    let mut recovered = ChatRun::new("chat-2", "/tmp/repo");
    recovered = recovered
        .apply(Command::Enqueue(make_turn(
            "crashed",
            "in-flight",
            false,
            vec![],
        )))
        .unwrap()
        .state;
    let t = recovered.next_start().unwrap();
    recovered = recovered
        .apply(Command::Start {
            ticket: t,
            model_id: Some("claude".into()),
            compact: false,
        })
        .unwrap()
        .state;
    recovered = recovered.apply(Command::Pause(true)).unwrap().state;
    recovered = recovered
        .apply(Command::Enqueue(make_turn(
            "urgent",
            "stop & inspect",
            true,
            vec![],
        )))
        .unwrap()
        .state;
    recovered = recovered
        .apply(Command::CrashReconcile {
            continue_after_crash: true,
            recovery_id: "rec-1".into(),
        })
        .unwrap()
        .state;
    let prio_ticket = recovered
        .next_start()
        .expect("priority turn behind restart_recovery must still bypass pause");
    assert_eq!(prio_ticket.head(), &QueueHead::Turn("urgent".into()));
}

#[test]
fn routine_reducer_blocks_retry_skip_quota_before_start_or_gate_trust() {
    let routine = gate_routine();
    let pending = create_run_state(
        "run-1",
        routine,
        "chat-1",
        RunOptions {
            gate_trust_approved: false,
            now: Timestamp::Millis(1_000),
            ..Default::default()
        },
    );
    for kind in [
        EventKind::RetryStep {
            step_id: Some("work".into()),
            lane_id: None,
        },
        EventKind::SkipStep,
        EventKind::QuotaHold {
            agent: Some("claude".into()),
            resets_at: None,
            reason: None,
        },
    ] {
        let tr = reduce_routine(
            &pending,
            RoutineEvent {
                kind,
                now: Timestamp::Millis(2_000),
            },
        );
        assert_eq!(tr.state.status, RunStatus::Pending);
        assert!(tr.state.started_at.is_none());
        assert!(!tr
            .effects
            .iter()
            .any(|e| matches!(e, Effect::RunGate { .. } | Effect::DispatchTurn { .. })));
    }

    // Start transitions to AwaitingGateTrust; RetryStep / SkipStep / QuotaHold must NOT bypass it.
    let awaiting = reduce_routine(
        &pending,
        RoutineEvent {
            kind: EventKind::Start,
            now: Timestamp::Millis(3_000),
        },
    )
    .state;
    assert_eq!(awaiting.status, RunStatus::AwaitingGateTrust);
    for kind in [
        EventKind::RetryStep {
            step_id: Some("work".into()),
            lane_id: None,
        },
        EventKind::SkipStep,
        EventKind::QuotaHold {
            agent: Some("claude".into()),
            resets_at: None,
            reason: None,
        },
    ] {
        let tr = reduce_routine(
            &awaiting,
            RoutineEvent {
                kind,
                now: Timestamp::Millis(4_000),
            },
        );
        assert_eq!(tr.state.status, RunStatus::AwaitingGateTrust);
        assert!(!tr
            .effects
            .iter()
            .any(|e| matches!(e, Effect::RunGate { .. } | Effect::DispatchTurn { .. })));
    }
}

#[derive(Clone, Debug)]
enum ChatOp {
    Enqueue {
        id: u8,
        text_empty: bool,
        has_att: bool,
        priority: bool,
    },
    BeginEdit(u8),
    SaveEdit {
        id: u8,
        text_empty: bool,
        has_att: bool,
    },
    CancelEdit(u8),
    Pause(bool),
    StartCurrent,
    StartStale,
    FinishActive,
    FinishForeign,
    SetScheduled(Vec<u8>),
    HandoffScheduled,
}

fn chat_op_strategy() -> impl Strategy<Value = ChatOp> {
    prop_oneof![
        (0u8..6, any::<bool>(), any::<bool>(), any::<bool>()).prop_map(
            |(id, text_empty, has_att, priority)| ChatOp::Enqueue {
                id,
                text_empty,
                has_att,
                priority,
            }
        ),
        (0u8..6).prop_map(ChatOp::BeginEdit),
        (0u8..6, any::<bool>(), any::<bool>()).prop_map(|(id, text_empty, has_att)| {
            ChatOp::SaveEdit {
                id,
                text_empty,
                has_att,
            }
        }),
        (0u8..6).prop_map(ChatOp::CancelEdit),
        any::<bool>().prop_map(ChatOp::Pause),
        Just(ChatOp::StartCurrent),
        Just(ChatOp::StartStale),
        Just(ChatOp::FinishActive),
        Just(ChatOp::FinishForeign),
        prop::collection::vec(0u8..4, 0..3).prop_map(ChatOp::SetScheduled),
        Just(ChatOp::HandoffScheduled),
    ]
}

fn assert_chat_invariants(state: &ChatRun) {
    assert!(!(state.active_turn().is_some() && state.active_routine().is_some()));
    let mut ids = HashSet::new();
    for turn in &state.queue().turns {
        assert!(ids.insert(turn.id.clone()), "duplicate queued turn id");
    }
    if let Some(active) = state.active_turn() {
        assert!(
            ids.insert(active.turn.id.clone()),
            "active turn id duplicated in queue"
        );
    }
    if state.active_turn().is_some() || state.active_routine().is_some() {
        assert!(state.next_start().is_none());
    }
}

proptest! {
    #[test]
    fn chat_run_preserves_state_machine_invariants(ops in prop::collection::vec(chat_op_strategy(), 1..40)) {
        let mut state = ChatRun::new("prop-chat", "/tmp/prop");
        let mut stale_ticket = None;
        let mut last_dispatch_id = 0u64;

        for op in ops {
            match op {
                ChatOp::Enqueue { id, text_empty, has_att, priority } => {
                    let text = if text_empty { "" } else { "hello" };
                    let atts = if has_att { vec!["a.png".into()] } else { vec![] };
                    if let Ok(tr) = state.apply(Command::Enqueue(make_turn(&format!("t{id}"), text, priority, atts))) {
                        state = tr.state;
                    }
                }
                ChatOp::BeginEdit(id) => {
                    if let Ok(tr) = state.apply(Command::BeginEdit(format!("t{id}"))) {
                        state = tr.state;
                    }
                }
                ChatOp::SaveEdit { id, text_empty, has_att } => {
                    let text = if text_empty { " " } else { "edited" };
                    let atts = if has_att { vec!["b.png".into()] } else { vec![] };
                    if let Ok(tr) = state.apply(Command::SaveEdit {
                        id: format!("t{id}"),
                        text: text.into(),
                        model_id: None,
                        attachments: atts,
                    }) {
                        state = tr.state;
                    }
                }
                ChatOp::CancelEdit(id) => {
                    if let Ok(tr) = state.apply(Command::CancelEdit(format!("t{id}"))) {
                        state = tr.state;
                    }
                }
                ChatOp::Pause(p) => {
                    if let Ok(tr) = state.apply(Command::Pause(p)) {
                        state = tr.state;
                    }
                }
                ChatOp::StartCurrent => {
                    if let Some(ticket) = state.next_start() {
                        if matches!(ticket.head(), QueueHead::Turn(_) | QueueHead::Routine(_)) {
                            stale_ticket = Some(ticket.clone());
                            if let Ok(tr) = state.apply(Command::Start {
                                ticket,
                                model_id: Some("claude".into()),
                                compact: false,
                            }) {
                                state = tr.state;
                                if let Some(active) = state.active_turn() {
                                    prop_assert!(active.dispatch_id > last_dispatch_id);
                                    last_dispatch_id = active.dispatch_id;
                                }
                            }
                        }
                    }
                }
                ChatOp::StartStale => {
                    if let Some(ticket) = &stale_ticket {
                        if state.next_start().as_ref() != Some(ticket) {
                            let res = state.apply(Command::Start {
                                ticket: ticket.clone(),
                                model_id: Some("claude".into()),
                                compact: false,
                            });
                            prop_assert_eq!(res.unwrap_err(), QueueError::StaleTicket);
                        }
                    }
                }
                ChatOp::FinishActive => {
                    if let Some(active) = state.active_turn() {
                        let tr = state.apply(Command::Finish {
                            dispatch_id: active.dispatch_id,
                            outcome: TurnOutcome::Done,
                        }).unwrap();
                        state = tr.state;
                    }
                }
                ChatOp::FinishForeign => {
                    let foreign = last_dispatch_id.saturating_add(999);
                    let before = state.clone();
                    let tr = state.apply(Command::Finish {
                        dispatch_id: foreign,
                        outcome: TurnOutcome::Done,
                    }).unwrap();
                    prop_assert_eq!(&tr.state, &before);
                    state = tr.state;
                }
                ChatOp::SetScheduled(ids) => {
                    let mapped: Vec<String> = ids.into_iter().map(|i| format!("s{i}")).collect();
                    if let Ok(tr) = state.apply(Command::SetScheduled(mapped)) {
                        state = tr.state;
                    }
                }
                ChatOp::HandoffScheduled => {
                    if let Some(ticket) = state.next_start() {
                        if let QueueHead::Scheduled(sid) = ticket.head().clone() {
                            let mut turn = make_turn(&sid, "scheduled run", false, vec![]);
                            turn.scheduled = true;
                            if let Ok(tr) = state.apply(Command::HandoffScheduled { ticket, turn }) {
                                state = tr.state;
                            }
                        }
                    }
                }
            }
            assert_chat_invariants(&state);
        }
    }

    #[test]
    fn routine_reducer_enforces_caps_and_gate_trust(
        ops in prop::collection::vec(0u8..12, 1..30),
        approve_trust in any::<bool>(),
    ) {
        let mut run = create_run_state(
            "prop-run",
            gate_routine(),
            "chat-prop",
            RunOptions {
                gate_trust_approved: false,
                now: Timestamp::Millis(10_000),
                ..Default::default()
            },
        );
        let mut now_ms = 10_000i64;
        for op in ops {
            now_ms += 500;
            let kind = match op {
                0 => EventKind::Start,
                1 if approve_trust => EventKind::ApproveGateTrust,
                2 => EventKind::LaneWorktreeReady {
                    lane_id: "work".into(),
                    worktree: Some(WorktreeRef {
                        path: "/tmp/wt".into(),
                        branch: "clanker/work".into(),
                        base: Some("main".into()),
                        base_commit: Some("0000".into()),
                        repo_root: Some("/tmp/repo".into()),
                        managed: Some(true),
                    }),
                    error: None,
                },
                3 => EventKind::LaneTurnDone {
                    lane_id: "work".into(),
                    summary: Some("done".into()),
                    head_commit: Some("abc".into()),
                },
                4 => EventKind::LaneFilesVerified {
                    lane_id: "work".into(),
                    ok: true,
                    changed_files: vec!["a.rs".into()],
                    violations: vec![],
                    head_commit: Some("abc".into()),
                    error: None,
                },
                5 => EventKind::GateResult {
                    step_id: "verify".into(),
                    ok: true,
                    results: vec![],
                    error: None,
                },
                6 => EventKind::RetryStep {
                    step_id: Some("work".into()),
                    lane_id: None,
                },
                7 => EventKind::SkipStep,
                8 => EventKind::QuotaHold {
                    agent: Some("claude".into()),
                    resets_at: None,
                    reason: None,
                },
                9 => EventKind::QuotaResumed,
                10 => EventKind::Pause,
                _ => EventKind::Resume,
            };
            let tr = reduce_routine(
                &run,
                RoutineEvent {
                    kind,
                    now: Timestamp::Millis(now_ms),
                },
            );
            let unapproved = tr.state.gate_trust_hash.is_some() && !tr.state.gate_trust_approved;
            if unapproved {
                prop_assert!(
                    !tr.effects.iter().any(|e| matches!(e, Effect::RunGate { .. })),
                    "RunGate emitted without gate trust approval"
                );
            }
            prop_assert!(tr.state.counters.turns_dispatched <= tr.state.caps.max_turns);
            prop_assert!(tr.state.counters.retries_used <= tr.state.caps.max_retries);
            prop_assert!(tr.state.current_step_index <= tr.state.routine.steps.len());
            run = tr.state;
        }
    }
}
