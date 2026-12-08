use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use clanker_core::chat_run::{
    ChatRun, Command, Effect, QueueError, QueueHead, QueuedTurn, SnapshotError, SnapshotWriter,
    TurnOutcome,
};
use serde_json::json;

fn turn(id: &str) -> QueuedTurn {
    QueuedTurn {
        id: id.into(),
        text: format!("Prompt {id}"),
        model_id: Some("auto".into()),
        ..Default::default()
    }
}

fn apply(run: &mut ChatRun, command: Command) -> Option<Effect> {
    let transition = run.apply(command).unwrap();
    *run = transition.state;
    transition.effect
}

fn start(run: &ChatRun) -> Command {
    Command::Start {
        ticket: run.next_start().unwrap(),
        model_id: Some("codex".into()),
        compact: false,
    }
}

#[test]
fn edit_reorder_and_pause_invalidate_async_plans_without_consuming_the_queue() {
    let mut run = ChatRun::new("chat", "/pinned");
    for id in ["a", "b", "c"] {
        apply(&mut run, Command::Enqueue(turn(id)));
    }
    let old = start(&run);
    apply(&mut run, Command::BeginEdit("a".into()));
    assert!(run.next_start().is_none());
    assert_eq!(run.apply(old), Err(QueueError::StaleTicket));

    apply(
        &mut run,
        Command::SaveEdit {
            id: "a".into(),
            text: "Edited".into(),
            model_id: Some("gemini".into()),
            attachments: vec!["image.png".into()],
        },
    );
    let old = start(&run);
    apply(
        &mut run,
        Command::Reorder(vec![
            "turn:b".into(),
            "turn:a".into(),
            "turn:b".into(),
            "bad:c".into(),
        ]),
    );
    assert_eq!(run.queue().order, ["turn:b", "turn:a"]);
    assert_eq!(run.apply(old), Err(QueueError::StaleTicket));
    let old = start(&run);
    apply(&mut run, Command::Pause(true));
    assert!(run.next_start().is_none());
    assert_eq!(run.apply(old), Err(QueueError::StaleTicket));
    apply(&mut run, Command::Pause(false));

    for id in ["b", "a", "c"] {
        let command = start(&run);
        let Some(Effect::DispatchTurn {
            active,
            project_root,
        }) = apply(&mut run, command)
        else {
            panic!("expected dispatch");
        };
        assert_eq!(active.turn.id, id);
        assert_eq!(project_root, "/pinned");
        if id == "a" {
            assert_eq!(active.turn.text, "Edited");
            assert_eq!(active.turn.model_id.as_deref(), Some("gemini"));
            assert_eq!(active.turn.attachments, ["image.png"]);
        }
        assert!(run.next_start().is_none());
        apply(
            &mut run,
            Command::Finish {
                dispatch_id: active.dispatch_id,
                outcome: TurnOutcome::Done,
            },
        );
    }
    assert!(run.next_start().is_none());
}

#[test]
fn scheduled_handoff_preserves_its_slot_and_active_routine_holds_all_dispatch() {
    let mut run = ChatRun::new("chat", "/pinned");
    apply(&mut run, Command::Enqueue(turn("before")));
    apply(&mut run, Command::EnqueueRoutine("barrier".into()));
    apply(&mut run, Command::Enqueue(turn("after")));
    apply(
        &mut run,
        Command::SetScheduled(vec!["later".into(), "first".into()]),
    );
    apply(
        &mut run,
        Command::Reorder(
            [
                "scheduled:first",
                "turn:before",
                "routine:barrier",
                "scheduled:later",
                "turn:after",
            ]
            .map(str::to_owned)
            .to_vec(),
        ),
    );

    let ticket = run.next_start().unwrap();
    assert_eq!(ticket.head(), &QueueHead::Scheduled("first".into()));
    apply(
        &mut run,
        Command::HandoffScheduled {
            ticket,
            turn: turn("first"),
        },
    );
    for id in ["first", "before"] {
        let command = start(&run);
        let Some(Effect::DispatchTurn { active, .. }) = apply(&mut run, command) else {
            panic!("expected turn {id}");
        };
        assert_eq!(active.turn.id, id);
        apply(
            &mut run,
            Command::Finish {
                dispatch_id: active.dispatch_id,
                outcome: TurnOutcome::Done,
            },
        );
    }
    // A scheduler acknowledgement can fail after the handoff was committed.
    apply(
        &mut run,
        Command::SetScheduled(vec!["first".into(), "later".into()]),
    );
    let command = start(&run);
    assert_eq!(
        apply(&mut run, command),
        Some(Effect::StartRoutine {
            run_id: "barrier".into()
        })
    );
    apply(
        &mut run,
        Command::Enqueue(QueuedTurn {
            priority: true,
            ..turn("urgent")
        }),
    );
    apply(&mut run, Command::RoutineFinished("stale".into()));
    apply(
        &mut run,
        Command::CrashReconcile {
            continue_after_crash: true,
            recovery_id: "recovery".into(),
        },
    );
    assert!(run.next_start().is_none());
    let json = serde_json::to_value(run).unwrap();
    let mut run: ChatRun = serde_json::from_value(json).unwrap();
    assert_eq!(run.active_routine(), Some("barrier"));
    apply(&mut run, Command::RoutineFinished("barrier".into()));
    assert_eq!(
        run.next_start().unwrap().head(),
        &QueueHead::Turn("urgent".into())
    );
    apply(&mut run, Command::Remove("urgent".into()));
    assert_eq!(
        run.next_start().unwrap().head(),
        &QueueHead::Scheduled("later".into())
    );
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let id = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("clanker-chat-run-{}-{id}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn snapshot_commit_and_crash_reconciliation_preserve_work_and_release_the_lock() {
    let dir = TempDir::new();
    let path = dir.0.join("chat.json");
    let initial = ChatRun::new("chat", "/pinned");
    let mut writer = SnapshotWriter::open(&path, initial.clone()).unwrap();
    assert!(matches!(
        SnapshotWriter::open(&path, initial.clone()),
        Err(SnapshotError::Io(_))
    ));

    writer
        .apply(Command::Enqueue(QueuedTurn {
            plan_mode: true,
            verify: true,
            ..turn("long")
        }))
        .unwrap();
    writer.apply(Command::Enqueue(turn("next"))).unwrap();
    writer
        .apply(Command::SetScheduled(vec!["scheduled".into()]))
        .unwrap();
    writer
        .apply(Command::Reorder(vec![
            "turn:long".into(),
            "scheduled:scheduled".into(),
        ]))
        .unwrap();
    let command = start(writer.state());
    let temporary = dir.0.join("chat.json.tmp");
    fs::create_dir(&temporary).unwrap();
    assert!(writer.apply(command.clone()).is_err());
    assert!(writer.state().active_turn().is_none());
    assert_eq!(writer.state().queue().turns.len(), 2);
    fs::remove_dir(&temporary).unwrap();
    let Some(Effect::DispatchTurn { active, .. }) = writer.apply(command).unwrap() else {
        panic!("expected dispatch");
    };
    let checkpoint = json!({"reply":"partial answer", "sessionId":"resumable"});
    writer
        .apply(Command::Checkpoint {
            dispatch_id: active.dispatch_id,
            checkpoint: checkpoint.clone(),
        })
        .unwrap();
    writer.apply(Command::Pause(true)).unwrap();
    let committed: ChatRun = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(committed.active_turn().unwrap().checkpoint, checkpoint);
    assert_eq!(committed.queue().turns[0].id, "next");
    drop(writer);

    // A temporary file from an abandoned write does not affect the committed snapshot.
    fs::write(temporary, b"incomplete JSON").unwrap();
    let mut writer = SnapshotWriter::open(&path, initial.clone()).unwrap();
    let recover = Command::CrashReconcile {
        continue_after_crash: true,
        recovery_id: "recovery".into(),
    };
    writer.apply(recover.clone()).unwrap();
    writer.apply(recover).unwrap();
    assert!(writer.state().next_start().is_none());
    assert_eq!(
        writer.state().interrupted_turn().unwrap().checkpoint,
        checkpoint
    );
    let queued = &writer.state().queue().turns;
    assert_eq!(queued.len(), 2);
    assert!(queued[0].plan_mode && queued[0].verify && queued[0].restart_recovery);
    assert_eq!(queued[0].model_id.as_deref(), Some("codex"));
    assert_eq!(queued[0].text, "continue");
    writer.apply(Command::Pause(false)).unwrap();
    assert_eq!(
        writer.state().next_start().unwrap().head(),
        &QueueHead::Turn("recovery".into())
    );
    writer
        .apply(Command::CrashReconcile {
            continue_after_crash: false,
            recovery_id: String::new(),
        })
        .unwrap();
    assert_eq!(
        writer.state().next_start().unwrap().head(),
        &QueueHead::Scheduled("scheduled".into())
    );
    drop(writer);
    assert!(matches!(
        SnapshotWriter::open(&path, ChatRun::new("chat", "/another")),
        Err(SnapshotError::IdentityMismatch)
    ));
}

#[test]
fn stop_waits_for_the_turn_and_a_crash_does_not_schedule_a_continue() {
    let mut run = ChatRun::new("chat", "/pinned");
    apply(&mut run, Command::Enqueue(turn("active")));
    apply(&mut run, Command::Enqueue(turn("waiting")));
    let command = start(&run);
    apply(&mut run, command);
    let id = run.active_turn().unwrap().dispatch_id;
    assert_eq!(
        apply(&mut run, Command::Stop),
        Some(Effect::StopTurn { dispatch_id: id })
    );
    assert_eq!(apply(&mut run, Command::Stop), None);
    assert!(run.next_start().is_none());
    apply(
        &mut run,
        Command::Finish {
            dispatch_id: id + 1,
            outcome: TurnOutcome::Done,
        },
    );
    assert!(run.active_turn().is_some());
    apply(
        &mut run,
        Command::CrashReconcile {
            continue_after_crash: true,
            recovery_id: "recovery".into(),
        },
    );
    assert!(run.interrupted_turn().unwrap().stopping);
    assert_eq!(run.queue().turns, [turn("waiting")]);
    assert!(run.queue().paused);
}

#[test]
fn saving_an_empty_edit_removes_its_slot_and_failure_preserves_pending_turns() {
    let mut run = ChatRun::new("chat", "/pinned");
    for id in ["a", "b", "c"] {
        apply(&mut run, Command::Enqueue(turn(id)));
    }
    apply(
        &mut run,
        Command::ReorderTurns(vec!["c".into(), "c".into(), "missing".into()]),
    );
    assert_eq!(
        run.next_start().unwrap().head(),
        &QueueHead::Turn("c".into())
    );
    apply(&mut run, Command::BeginEdit("c".into()));
    apply(
        &mut run,
        Command::SaveEdit {
            id: "c".into(),
            text: " ".into(),
            model_id: None,
            attachments: Vec::new(),
        },
    );
    assert_eq!(
        run.next_start().unwrap().head(),
        &QueueHead::Turn("a".into())
    );
    let command = start(&run);
    apply(&mut run, command);
    let id = run.active_turn().unwrap().dispatch_id;
    apply(
        &mut run,
        Command::Finish {
            dispatch_id: id,
            outcome: TurnOutcome::Failed,
        },
    );
    assert!(run.next_start().is_none());
    assert_eq!(run.queue().turns, [turn("b")]);
    assert!(run.queue().paused);
}
