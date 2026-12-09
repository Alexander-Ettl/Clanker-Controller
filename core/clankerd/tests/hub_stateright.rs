//! Exhaustive Stateright BFS model-checking suite for `clankerd::HubCore` (`VERIFY-01` Phase 1).
//!
//! Verifies three safety invariants and three non-vacuous reachability properties across
//! every interleaving of client attach/replay, live broadcast, disconnect/reconnect,
//! racing approval answers, active runs, idle probes, and idle timeouts:
//! 1. Zero-gap, zero-duplicate event delivery (`!delivery_violation`, contiguous cursors).
//! 2. At-most-once approval forwarding (`approval_forward_counts <= 1`, pending/settled disjoint).
//! 3. Safe idle shutdown (`can_idle_shutdown() => attached == 0 && !run_active`, and reachable).

use clankerd::{ApprovalId, ClientId, HubApprovalDisposition, HubCore, Seq};
use stateright::{Checker, Model, Property};

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum HubAction {
    StartRun,
    FinishRun,
    Attach {
        client: ClientId,
        since: Seq,
    },
    Disconnect(ClientId),
    EmitDelta,
    EmitApproval(ApprovalId),
    AnswerApproval {
        client: ClientId,
        approval: ApprovalId,
        approved: bool,
    },
    RecordProbe {
        ok: bool,
        pids: usize,
    },
    AdvanceIdleTimeout,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct HubModelState {
    hub: HubCore,
    reconnected_after_miss: bool,
}

struct HubCoreModel {
    buffer_limit: usize,
    max_seq: Seq,
    clients: Vec<ClientId>,
    approvals: Vec<ApprovalId>,
}

impl Model for HubCoreModel {
    type State = HubModelState;
    type Action = HubAction;

    fn init_states(&self) -> Vec<Self::State> {
        vec![HubModelState {
            hub: HubCore::new(self.buffer_limit),
            reconnected_after_miss: false,
        }]
    }

    fn actions(&self, state: &Self::State, actions: &mut Vec<Self::Action>) {
        let hub = &state.hub;
        // FinishRun emits a sequenced TurnComplete event, so bound StartRun to keep
        // the total sequence space strictly finite while still allowing FinishRun
        // whenever a run is active.
        if !hub.is_run_active() {
            if hub.latest_seq() + 1 < self.max_seq {
                actions.push(HubAction::StartRun);
            }
        } else {
            actions.push(HubAction::FinishRun);
        }

        for &client in &self.clients {
            if hub.is_attached(client) {
                actions.push(HubAction::Disconnect(client));
            } else {
                let cursor = hub.clients().get(&client).map_or(0, |c| c.cursor);
                actions.push(HubAction::Attach {
                    client,
                    since: cursor,
                });
                // Also test stale/rewound `last_seen_seq = 0` on reconnect (must not duplicate).
                if cursor > 0 {
                    actions.push(HubAction::Attach { client, since: 0 });
                }
            }
        }

        if hub.latest_seq() + 1 < self.max_seq && hub.is_run_active() {
            actions.push(HubAction::EmitDelta);
            for &approval in &self.approvals {
                if !hub.pending_approvals().contains(&approval)
                    && !hub.settled_approvals().contains(&approval)
                {
                    actions.push(HubAction::EmitApproval(approval));
                }
            }
        }

        for &client in &self.clients {
            if !hub.is_attached(client) {
                continue;
            }
            for &approval in &self.approvals {
                if hub.pending_approvals().contains(&approval)
                    || hub.settled_approvals().contains(&approval)
                {
                    actions.push(HubAction::AnswerApproval {
                        client,
                        approval,
                        approved: true,
                    });
                }
            }
        }

        actions.push(HubAction::RecordProbe { ok: true, pids: 0 });
        actions.push(HubAction::RecordProbe { ok: false, pids: 1 });
        actions.push(HubAction::AdvanceIdleTimeout);
    }

    fn next_state(&self, last_state: &Self::State, action: Self::Action) -> Option<Self::State> {
        let mut next = last_state.clone();
        match action {
            HubAction::StartRun => next.hub.start_run(),
            HubAction::FinishRun => {
                next.hub.finish_run();
            }
            HubAction::Attach { client, since } => {
                let prev_cursor = next.hub.clients().get(&client).map_or(0, |c| c.cursor);
                let missed = next.hub.latest_seq() > prev_cursor && prev_cursor > 0;
                let outcome = next.hub.attach(client, since);
                if missed && !outcome.replayed.is_empty() {
                    next.reconnected_after_miss = true;
                }
            }
            HubAction::Disconnect(client) => {
                next.hub.disconnect(client);
            }
            HubAction::EmitDelta => {
                next.hub.emit_delta();
            }
            HubAction::EmitApproval(approval) => {
                next.hub.emit_approval_required(approval);
            }
            HubAction::AnswerApproval {
                client,
                approval,
                approved,
            } => {
                let disp = next.hub.answer_approval(client, approval, approved);
                if disp == HubApprovalDisposition::Forward {
                    debug_assert_eq!(next.hub.approval_forward_counts().get(&approval), Some(&1));
                }
            }
            HubAction::RecordProbe { ok, pids } => next.hub.record_probe(ok, pids),
            HubAction::AdvanceIdleTimeout => next.hub.advance_idle_timeout(),
        }
        Some(next)
    }

    fn properties(&self) -> Vec<Property<Self>> {
        vec![
            Property::<Self>::always("zero_gap_zero_dup_delivery", |_, s| {
                let latest = s.hub.latest_seq();
                s.hub.clients().values().all(|c| {
                    if c.delivery_violation {
                        return false;
                    }
                    if c.cursor > latest {
                        return false;
                    }
                    if c.attached && !c.saw_truncation {
                        c.cursor == latest && c.delivered_count <= latest
                    } else {
                        true
                    }
                })
            }),
            Property::<Self>::always("at_most_once_approval_forward", |_, s| {
                let counts_ok = s.hub.approval_forward_counts().values().all(|&n| n <= 1);
                let disjoint = s
                    .hub
                    .pending_approvals()
                    .is_disjoint(s.hub.settled_approvals());
                counts_ok && disjoint
            }),
            Property::<Self>::always("safe_idle_shutdown", |_, s| {
                if s.hub.can_idle_shutdown() {
                    s.hub.attached_client_count() == 0 && !s.hub.is_run_active()
                } else {
                    true
                }
            }),
            Property::<Self>::sometimes("idle_shutdown_reachable", |_, s| {
                s.hub.can_idle_shutdown()
            }),
            Property::<Self>::sometimes("approval_forwarded_reachable", |_, s| {
                s.hub.approval_forward_counts().values().any(|&n| n == 1)
            }),
            Property::<Self>::sometimes("reconnect_replay_reachable", |_, s| {
                s.reconnected_after_miss
            }),
        ]
    }
}

#[test]
fn stateright_hub_core_exhaustive_untruncated() {
    let checker = HubCoreModel {
        buffer_limit: 8,
        max_seq: 4,
        clients: vec![1, 2],
        approvals: vec![1],
    }
    .checker()
    .threads(num_threads())
    .spawn_bfs()
    .join();

    checker.assert_properties();
    assert!(
        checker.unique_state_count() > 50,
        "expected non-trivial state space, explored {}",
        checker.unique_state_count()
    );
}

#[test]
fn stateright_hub_core_exhaustive_ring_eviction() {
    let checker = HubCoreModel {
        buffer_limit: 2,
        max_seq: 4,
        clients: vec![1, 2],
        approvals: vec![1],
    }
    .checker()
    .threads(num_threads())
    .spawn_bfs()
    .join();

    checker.assert_properties();
    assert!(
        checker.unique_state_count() > 50,
        "expected non-trivial evicted state space, explored {}",
        checker.unique_state_count()
    );
}

fn num_threads() -> usize {
    std::thread::available_parallelism()
        .map(|n| n.get().min(4))
        .unwrap_or(1)
}
