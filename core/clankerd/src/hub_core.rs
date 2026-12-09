//! Pure, deterministic session-hub state machine extracted from [`crate::hub::Hub`].
//!
//! Designed for exhaustive state-space model checking (`VERIFY-01` Phase 1) with
//! zero I/O, threads, sockets, channels, or wall-clock dependencies.
//!
//! Models the three core safety properties of `clankerd`'s shared session hub:
//! 1. **Zero-gap, zero-duplicate delivery** across live attach, bounded replay
//!    from `last_seen_seq`, live broadcast, disconnect, and reconnect.
//! 2. **At-most-once approval forwarding** even when multiple attached clients
//!    race to answer the same pending approval.
//! 3. **Safe idle shutdown**: [`HubCore::can_idle_shutdown`] is never `true`
//!    while any client is attached or any child run is active, and becomes
//!    `true` once both are empty/inactive and the idle probe & timeout confirm it.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// Logical client identifier in [`HubCore`].
pub type ClientId = u8;

/// Logical approval action identifier in [`HubCore`].
pub type ApprovalId = u8;

/// Monotonic 1-based sequence number assigned to every session event.
pub type Seq = u64;

/// Kind of event recorded in the session event log.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum HubEventKind {
    Delta,
    ApprovalRequired(ApprovalId),
    ApprovalSettled {
        approval_id: ApprovalId,
        approved: bool,
    },
    TurnComplete,
}

/// One sequenced event in the session log.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct SequencedEvent {
    pub seq: Seq,
    pub kind: HubEventKind,
}

/// Disposition returned by [`HubCore::answer_approval`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum HubApprovalDisposition {
    /// First valid answer for a pending approval: forward once to the multiplexer.
    Forward,
    /// Approval was already settled by another client: absorb without double-forwarding.
    AlreadySettled,
    /// Approval ID is not currently pending and was never settled.
    Unknown,
}

/// Result returned when a client attaches (or re-attaches) to the session.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AttachOutcome {
    /// Events replayed atomically upon attach (`seq > effective_cursor`).
    pub replayed: Vec<SequencedEvent>,
    /// Currently pending approvals at the exact attach snapshot.
    pub pending_approvals: BTreeSet<ApprovalId>,
    /// `true` if older events between `last_seen_seq` and the retained ring buffer
    /// head were evicted due to `buffer_limit`.
    pub truncated: bool,
    /// Highest sequence number evicted before the start of the ring buffer (0 if none).
    pub dropped_through: Seq,
}

/// Per-client delivery state tracked by [`HubCore`].
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct ClientDeliveryState {
    pub attached: bool,
    /// Highest contiguous sequence number delivered to this client so far (`0` = none).
    pub cursor: Seq,
    /// Total number of event frames delivered to this client (replay + live).
    pub delivered_count: u64,
    /// Set to `true` if a non-eviction gap or duplicate sequence was ever delivered.
    pub delivery_violation: bool,
    /// Whether this client ever experienced bounded ring-buffer truncation on reconnect.
    pub saw_truncation: bool,
}

impl ClientDeliveryState {
    fn record_delivery(&mut self, seq: Seq) {
        if seq != self.cursor + 1 {
            self.delivery_violation = true;
        }
        self.cursor = seq;
        self.delivered_count += 1;
    }

    fn record_truncated_delivery(&mut self, seq: Seq) {
        if seq <= self.cursor {
            self.delivery_violation = true;
        }
        self.cursor = seq;
        self.delivered_count += 1;
    }
}

/// Pure deterministic model of `clankerd`'s session hub.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct HubCore {
    buffer_limit: usize,
    next_seq: Seq,
    dropped_through: Seq,
    event_log: VecDeque<SequencedEvent>,
    clients: BTreeMap<ClientId, ClientDeliveryState>,
    pending_approvals: BTreeSet<ApprovalId>,
    settled_approvals: BTreeSet<ApprovalId>,
    approval_forward_counts: BTreeMap<ApprovalId, u32>,
    run_active: bool,
    probe_idle_confirmed: bool,
    idle_timeout_elapsed: bool,
}

impl HubCore {
    /// Creates a new empty `HubCore` with the given bounded ring-buffer capacity.
    /// A `buffer_limit` of `0` is clamped to `1`.
    pub fn new(buffer_limit: usize) -> Self {
        Self {
            buffer_limit: buffer_limit.max(1),
            next_seq: 1,
            dropped_through: 0,
            event_log: VecDeque::new(),
            clients: BTreeMap::new(),
            pending_approvals: BTreeSet::new(),
            settled_approvals: BTreeSet::new(),
            approval_forward_counts: BTreeMap::new(),
            run_active: false,
            probe_idle_confirmed: false,
            idle_timeout_elapsed: false,
        }
    }

    /// Maximum number of recent events retained in the replay ring buffer.
    pub fn buffer_limit(&self) -> usize {
        self.buffer_limit
    }

    /// Latest emitted sequence number (`0` if no events have been emitted).
    pub fn latest_seq(&self) -> Seq {
        self.next_seq - 1
    }

    /// Highest sequence number evicted from the bounded ring buffer (`0` if none).
    pub fn dropped_through(&self) -> Seq {
        self.dropped_through
    }

    /// Number of currently attached clients.
    pub fn attached_client_count(&self) -> usize {
        self.clients.values().filter(|c| c.attached).count()
    }

    /// Whether a client is currently attached.
    pub fn is_attached(&self, client_id: ClientId) -> bool {
        self.clients.get(&client_id).is_some_and(|c| c.attached)
    }

    /// Per-client delivery tracker.
    pub fn clients(&self) -> &BTreeMap<ClientId, ClientDeliveryState> {
        &self.clients
    }

    /// Currently buffered events in monotonic sequence order.
    pub fn buffered_events(&self) -> &VecDeque<SequencedEvent> {
        &self.event_log
    }

    /// Approvals currently awaiting a client decision.
    pub fn pending_approvals(&self) -> &BTreeSet<ApprovalId> {
        &self.pending_approvals
    }

    /// Approvals already settled.
    pub fn settled_approvals(&self) -> &BTreeSet<ApprovalId> {
        &self.settled_approvals
    }

    /// Number of times each `ApprovalId` was forwarded to the multiplexer.
    pub fn approval_forward_counts(&self) -> &BTreeMap<ApprovalId, u32> {
        &self.approval_forward_counts
    }

    /// Whether a child CLI run is currently active.
    pub fn is_run_active(&self) -> bool {
        self.run_active
    }

    /// Marks the start of an active child run.
    pub fn start_run(&mut self) {
        self.run_active = true;
        self.probe_idle_confirmed = false;
        self.idle_timeout_elapsed = false;
    }

    /// Marks the completion of an active child run, clears stale pending approvals,
    /// and emits a sequenced `TurnComplete` event to attached subscribers.
    pub fn finish_run(&mut self) -> Option<SequencedEvent> {
        if !self.run_active {
            return None;
        }
        self.run_active = false;
        self.pending_approvals.clear();
        Some(self.record_and_broadcast(HubEventKind::TurnComplete))
    }

    /// Atomically attaches `client_id` and replays buffered events strictly after
    /// `last_seen_seq` (clamped to the client's already-delivered cursor if it is
    /// re-attaching while still subscribed, preventing duplicate delivery).
    pub fn attach(&mut self, client_id: ClientId, last_seen_seq: Seq) -> AttachOutcome {
        self.idle_timeout_elapsed = false;
        self.probe_idle_confirmed = false;

        let entry = self.clients.entry(client_id).or_default();
        let effective_since = if entry.attached {
            last_seen_seq.max(entry.cursor)
        } else {
            // Reconnecting client may report its last_seen_seq; clamp to its
            // already-recorded cursor if it re-sends a smaller value so the
            // hub never re-delivers already-acknowledged frames.
            last_seen_seq.max(entry.cursor)
        };
        entry.attached = true;

        let truncated = effective_since < self.dropped_through;
        if truncated {
            entry.saw_truncation = true;
        }

        let mut replayed = Vec::new();
        for &ev in &self.event_log {
            if ev.seq > effective_since {
                if truncated && replayed.is_empty() {
                    entry.record_truncated_delivery(ev.seq);
                } else {
                    entry.record_delivery(ev.seq);
                }
                replayed.push(ev);
            }
        }

        AttachOutcome {
            replayed,
            pending_approvals: self.pending_approvals.clone(),
            truncated,
            dropped_through: self.dropped_through,
        }
    }

    /// Detaches/disconnects `client_id` without killing any active child run.
    /// Resets the idle timer window (matching `Hub::unregister`).
    pub fn disconnect(&mut self, client_id: ClientId) -> bool {
        let was_attached = match self.clients.get_mut(&client_id) {
            Some(c) if c.attached => {
                c.attached = false;
                true
            }
            _ => false,
        };
        if was_attached {
            self.idle_timeout_elapsed = false;
            self.probe_idle_confirmed = false;
        }
        was_attached
    }

    /// Emits a live `Delta` event into the session log and broadcasts to all
    /// currently attached clients.
    pub fn emit_delta(&mut self) -> SequencedEvent {
        self.record_and_broadcast(HubEventKind::Delta)
    }

    /// Records a new pending approval request and broadcasts it to attached clients.
    /// Returns `None` if `approval_id` is already pending or already settled.
    pub fn emit_approval_required(&mut self, approval_id: ApprovalId) -> Option<SequencedEvent> {
        if self.pending_approvals.contains(&approval_id)
            || self.settled_approvals.contains(&approval_id)
        {
            return None;
        }
        self.pending_approvals.insert(approval_id);
        Some(self.record_and_broadcast(HubEventKind::ApprovalRequired(approval_id)))
    }

    /// Processes an inbound approval answer from `client_id`:
    /// - If `approval_id` is pending: removes it from `pending_approvals`, marks it
    ///   settled, increments its forward counter, broadcasts an `ApprovalSettled`
    ///   event to all attached clients, and returns [`HubApprovalDisposition::Forward`].
    /// - If `approval_id` was already settled: returns
    ///   [`HubApprovalDisposition::AlreadySettled`] without forwarding again.
    /// - Otherwise returns [`HubApprovalDisposition::Unknown`].
    pub fn answer_approval(
        &mut self,
        client_id: ClientId,
        approval_id: ApprovalId,
        approved: bool,
    ) -> HubApprovalDisposition {
        if !self.is_attached(client_id) {
            return HubApprovalDisposition::Unknown;
        }
        self.idle_timeout_elapsed = false;

        if self.pending_approvals.remove(&approval_id) {
            self.settled_approvals.insert(approval_id);
            *self.approval_forward_counts.entry(approval_id).or_insert(0) += 1;
            self.record_and_broadcast(HubEventKind::ApprovalSettled {
                approval_id,
                approved,
            });
            return HubApprovalDisposition::Forward;
        }

        if self.settled_approvals.contains(&approval_id) {
            return HubApprovalDisposition::AlreadySettled;
        }

        HubApprovalDisposition::Unknown
    }

    /// Records the result of an internal `active_pids` idle probe.
    /// A failed probe (`ok == false`) or non-zero child count (or an active run)
    /// keeps `probe_idle_confirmed == false` and resets the idle timeout.
    pub fn record_probe(&mut self, ok: bool, reported_pids: usize) {
        let effective_busy = !ok || reported_pids > 0 || self.run_active;
        if effective_busy {
            self.probe_idle_confirmed = false;
            self.idle_timeout_elapsed = false;
        } else if self.attached_client_count() == 0 {
            self.probe_idle_confirmed = true;
        }
    }

    /// Advances logical time past the idle shutdown threshold.
    /// Only takes effect when no clients are attached and no child run is active.
    pub fn advance_idle_timeout(&mut self) {
        self.idle_timeout_elapsed = self.attached_client_count() == 0 && !self.run_active;
    }

    /// Returns `true` iff the daemon is safe to shut down for idleness:
    /// zero attached clients, no active child run, fresh zero-PID probe, and
    /// idle timeout elapsed.
    pub fn can_idle_shutdown(&self) -> bool {
        self.attached_client_count() == 0
            && !self.run_active
            && self.probe_idle_confirmed
            && self.idle_timeout_elapsed
    }

    fn record_and_broadcast(&mut self, kind: HubEventKind) -> SequencedEvent {
        let ev = SequencedEvent {
            seq: self.next_seq,
            kind,
        };
        self.next_seq += 1;

        if self.event_log.len() >= self.buffer_limit {
            if let Some(evicted) = self.event_log.pop_front() {
                self.dropped_through = evicted.seq;
            }
        }
        self.event_log.push_back(ev);

        for client in self.clients.values_mut() {
            if client.attached {
                client.record_delivery(ev.seq);
            }
        }
        ev
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attach_replay_live_disconnect_reconnect_zero_gap_zero_dup() {
        let mut hub = HubCore::new(16);
        hub.start_run();
        let e1 = hub.emit_delta();
        let e2 = hub.emit_delta();
        assert_eq!((e1.seq, e2.seq), (1, 2));

        let att = hub.attach(1, 0);
        assert_eq!(att.replayed, vec![e1, e2]);
        assert!(!att.truncated);

        let e3 = hub.emit_delta();
        assert_eq!(hub.clients()[&1].cursor, 3);
        assert_eq!(hub.clients()[&1].delivered_count, 3);
        assert!(!hub.clients()[&1].delivery_violation);

        // Disconnect client 1, emit e4 & e5, reconnect from cursor 3.
        assert!(hub.disconnect(1));
        let e4 = hub.emit_delta();
        let e5 = hub.emit_delta();
        let reatt = hub.attach(1, 3);
        assert_eq!(reatt.replayed, vec![e4, e5]);
        assert_eq!(hub.clients()[&1].cursor, 5);
        assert_eq!(hub.clients()[&1].delivered_count, 5);
        assert!(!hub.clients()[&1].delivery_violation);
        assert_eq!(e3.seq, 3);
    }

    #[test]
    fn concurrent_approval_answers_forward_strictly_once() {
        let mut hub = HubCore::new(16);
        hub.start_run();
        hub.attach(1, 0);
        hub.attach(2, 0);
        hub.emit_approval_required(7).unwrap();

        assert_eq!(
            hub.answer_approval(1, 7, true),
            HubApprovalDisposition::Forward
        );
        assert_eq!(
            hub.answer_approval(2, 7, false),
            HubApprovalDisposition::AlreadySettled
        );
        assert!(hub.pending_approvals().is_empty());
        assert_eq!(hub.approval_forward_counts().get(&7), Some(&1));
    }

    #[test]
    fn idle_shutdown_requires_zero_clients_no_run_probe_and_timeout() {
        let mut hub = HubCore::new(8);
        hub.start_run();
        hub.attach(1, 0);
        hub.record_probe(true, 0);
        hub.advance_idle_timeout();
        assert!(!hub.can_idle_shutdown());

        // Disconnect while run is still active -> still NOT idle.
        hub.disconnect(1);
        hub.record_probe(true, 0);
        hub.advance_idle_timeout();
        assert!(!hub.can_idle_shutdown());

        // Finish run -> still need fresh probe + timeout.
        hub.finish_run();
        assert!(!hub.can_idle_shutdown());
        hub.record_probe(true, 0);
        assert!(!hub.can_idle_shutdown());
        hub.advance_idle_timeout();
        assert!(hub.can_idle_shutdown());
    }
}
