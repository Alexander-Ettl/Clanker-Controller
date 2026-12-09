//! Pure chat queue transitions. The snapshot writer commits a transition before returning its effect.

mod snapshot;
pub use snapshot::{SnapshotError, SnapshotWriter};

use std::collections::{BTreeSet, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use thiserror::Error;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct QueuedTurn {
    pub id: String,
    pub text: String,
    pub model_id: Option<String>,
    pub attachments: Vec<String>,
    pub plan_mode: bool,
    pub verify: bool,
    pub priority: bool,
    pub scheduled: bool,
    pub restart_recovery: bool,
    #[serde(flatten)]
    pub metadata: Map<String, Value>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TurnQueue {
    pub turns: Vec<QueuedTurn>,
    pub paused: bool,
    pub order: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveTurn {
    pub dispatch_id: u64,
    pub turn: QueuedTurn,
    pub model_id: Option<String>,
    pub checkpoint: Value,
    pub stopping: bool,
    pub compact: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRun {
    chat_id: String,
    project_root: String,
    #[serde(default)]
    turn_queue: TurnQueue,
    #[serde(default)]
    scheduled: Vec<String>,
    #[serde(default)]
    handed_off: BTreeSet<String>,
    #[serde(default)]
    routines: Vec<String>,
    active_routine: Option<String>,
    active_turn: Option<ActiveTurn>,
    interrupted_turn: Option<ActiveTurn>,
    #[serde(default)]
    revision: u64,
    #[serde(skip)]
    editing: BTreeSet<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum QueueHead {
    Turn(String),
    Scheduled(String),
    Routine(String),
}

/// A ticket is valid through asynchronous planning only while the queue revision stays current.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartTicket {
    chat_id: String,
    revision: u64,
    head: QueueHead,
}

impl StartTicket {
    pub fn head(&self) -> &QueueHead {
        &self.head
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TurnOutcome {
    Done,
    Failed,
    Stopped,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Command {
    Enqueue(QueuedTurn),
    Remove(String),
    BeginEdit(String),
    SaveEdit {
        id: String,
        text: String,
        model_id: Option<String>,
        attachments: Vec<String>,
    },
    CancelEdit(String),
    /// Set explicit mixed queue ranks using `turn:`, `scheduled:` and `routine:` keys.
    Reorder(Vec<String>),
    /// Change the FIFO order of queued turns without altering their mixed queue ranks.
    ReorderTurns(Vec<String>),
    Pause(bool),
    /// Updates the external scheduler's pending rows in its stable order.
    SetScheduled(Vec<String>),
    HandoffScheduled {
        ticket: StartTicket,
        turn: QueuedTurn,
    },
    EnqueueRoutine(String),
    RemoveRoutine(String),
    Start {
        ticket: StartTicket,
        model_id: Option<String>,
        compact: bool,
    },
    RoutineFinished(String),
    Checkpoint {
        dispatch_id: u64,
        checkpoint: Value,
    },
    Finish {
        dispatch_id: u64,
        outcome: TurnOutcome,
    },
    Stop,
    CrashReconcile {
        continue_after_crash: bool,
        recovery_id: String,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum Effect {
    DispatchTurn {
        active: ActiveTurn,
        project_root: String,
    },
    StartRoutine {
        run_id: String,
    },
    StopTurn {
        dispatch_id: u64,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Transition {
    pub state: ChatRun,
    pub effect: Option<Effect>,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum QueueError {
    #[error("invalid or duplicate queue id: {0}")]
    InvalidId(String),
    #[error("unknown queued item: {0}")]
    UnknownItem(String),
    #[error("the queue changed while the next item was being prepared")]
    StaleTicket,
    #[error("the chat queue revision is exhausted")]
    RevisionExhausted,
}

impl ChatRun {
    pub fn new(chat_id: impl Into<String>, project_root: impl Into<String>) -> Self {
        Self {
            chat_id: chat_id.into(),
            project_root: project_root.into(),
            turn_queue: TurnQueue::default(),
            scheduled: Vec::new(),
            handed_off: BTreeSet::new(),
            routines: Vec::new(),
            active_routine: None,
            active_turn: None,
            interrupted_turn: None,
            revision: 0,
            editing: BTreeSet::new(),
        }
    }

    pub fn chat_id(&self) -> &str {
        &self.chat_id
    }
    pub fn project_root(&self) -> &str {
        &self.project_root
    }
    pub fn queue(&self) -> &TurnQueue {
        &self.turn_queue
    }
    pub fn active_turn(&self) -> Option<&ActiveTurn> {
        self.active_turn.as_ref()
    }
    pub fn active_routine(&self) -> Option<&str> {
        self.active_routine.as_deref()
    }
    pub fn interrupted_turn(&self) -> Option<&ActiveTurn> {
        self.interrupted_turn.as_ref()
    }

    pub fn next_start(&self) -> Option<StartTicket> {
        if self.active_turn.is_some() || self.active_routine.is_some() {
            return None;
        }
        let queue = &self.turn_queue;
        let head =
            if let Some(priority_turn) = queue
                .turns
                .iter()
                .find(|turn| turn.priority && !turn.restart_recovery)
            {
                QueueHead::Turn(priority_turn.id.clone())
            } else {
                if queue.paused {
                    return None;
                }
                let candidates =
                    self.scheduled
                        .iter()
                        .map(|id| {
                            (
                                "scheduled",
                                id,
                                QueueHead::Scheduled as fn(String) -> QueueHead,
                            )
                        })
                        .chain(queue.turns.iter().map(|turn| {
                            let prefix = if turn.scheduled { "scheduled" } else { "turn" };
                            (prefix, &turn.id, QueueHead::Turn as fn(String) -> QueueHead)
                        }))
                        .chain(self.routines.iter().map(|id| {
                            ("routine", id, QueueHead::Routine as fn(String) -> QueueHead)
                        }));
                let (_, id, to_head) = candidates.min_by_key(|(prefix, id, _)| {
                    queue
                        .order
                        .iter()
                        .position(|key| key.split_once(':') == Some((*prefix, id.as_str())))
                        .unwrap_or(usize::MAX)
                })?;
                to_head(id.clone())
            };
        if let QueueHead::Turn(id) = &head {
            let turn = queue.turns.iter().find(|turn| &turn.id == id)?;
            if self.editing.contains(id)
                || (turn.text.trim().is_empty() && turn.attachments.is_empty())
            {
                return None;
            }
        }
        Some(StartTicket {
            chat_id: self.chat_id.clone(),
            revision: self.revision,
            head,
        })
    }

    /// The caller can evaluate this without a filesystem or a live provider.
    pub fn apply(&self, command: Command) -> Result<Transition, QueueError> {
        let mut state = self.clone();
        let effect = state.apply_command(command)?;
        if state != *self || effect.is_some() {
            state.revision = self
                .revision
                .checked_add(1)
                .ok_or(QueueError::RevisionExhausted)?;
        }
        Ok(Transition { state, effect })
    }

    fn apply_command(&mut self, command: Command) -> Result<Option<Effect>, QueueError> {
        match command {
            Command::Enqueue(turn) => {
                self.check_turn_id(&turn.id)?;
                if turn.scheduled {
                    self.record_handoff(&turn.id)?;
                }
                if turn.priority {
                    self.turn_queue.turns.insert(0, turn);
                } else {
                    self.turn_queue.turns.push(turn);
                }
            }
            Command::Remove(id) => {
                self.remove_turn(&id)?;
            }
            Command::BeginEdit(id) => {
                self.find_turn(&id)?;
                self.editing.insert(id);
            }
            Command::SaveEdit {
                id,
                text,
                model_id,
                attachments,
            } => {
                if text.trim().is_empty() && attachments.is_empty() {
                    self.remove_turn(&id)?;
                } else {
                    let turn = self.find_turn(&id)?;
                    turn.text = text;
                    turn.model_id = model_id;
                    turn.attachments = attachments;
                    self.editing.remove(&id);
                }
            }
            Command::CancelEdit(id) => {
                self.editing.remove(&id);
            }
            Command::Reorder(order) => self.turn_queue.order = clean_order(order),
            Command::ReorderTurns(ids) => {
                self.turn_queue.turns.sort_by_key(|turn| {
                    ids.iter()
                        .position(|id| id == &turn.id)
                        .unwrap_or(usize::MAX)
                });
            }
            Command::Pause(paused) => self.turn_queue.paused = paused,
            Command::SetScheduled(ids) => {
                let pending: HashSet<_> = ids.iter().collect();
                // Keep receipts while the scheduler still reports the row as pending.
                self.handed_off.retain(|id| pending.contains(id));
                let mut seen = HashSet::new();
                self.scheduled = ids
                    .into_iter()
                    .filter(|id| {
                        valid_id(id)
                            && seen.insert(id.clone())
                            && !self.handed_off.contains(id)
                            && !self
                                .turn_queue
                                .turns
                                .iter()
                                .any(|turn| turn.scheduled && turn.id == *id)
                            && !self.active_turn.as_ref().is_some_and(|active| {
                                active.turn.scheduled && active.turn.id == *id
                            })
                    })
                    .collect();
            }
            Command::HandoffScheduled { ticket, mut turn } => {
                self.check_ticket(&ticket)?;
                if ticket.head != QueueHead::Scheduled(turn.id.clone()) {
                    return Err(QueueError::StaleTicket);
                }
                self.check_turn_id(&turn.id)?;
                self.record_handoff(&turn.id)?;
                turn.scheduled = true;
                // Keep an unranked scheduler head ahead of the other unranked rows after handoff.
                let key = format!("scheduled:{}", turn.id);
                if !self.turn_queue.order.contains(&key) {
                    self.turn_queue.order.insert(0, key);
                }
                self.turn_queue.turns.push(turn);
            }
            Command::EnqueueRoutine(id) => {
                if !valid_id(&id)
                    || self.routines.contains(&id)
                    || self.active_routine.as_ref() == Some(&id)
                {
                    return Err(QueueError::InvalidId(id));
                }
                let key = format!("routine:{id}");
                self.rank_pending();
                if !self.turn_queue.order.contains(&key) {
                    self.turn_queue.order.push(key);
                }
                self.routines.push(id);
            }
            Command::RemoveRoutine(id) => {
                self.routines.retain(|pending| pending != &id);
                self.remove_rank("routine", &id);
            }
            Command::Start {
                ticket,
                model_id,
                compact,
            } => {
                self.check_ticket(&ticket)?;
                match ticket.head {
                    QueueHead::Turn(id) => {
                        let turn = self.remove_turn(&id)?;
                        let active = ActiveTurn {
                            dispatch_id: self
                                .revision
                                .checked_add(1)
                                .ok_or(QueueError::RevisionExhausted)?,
                            model_id: model_id.or_else(|| turn.model_id.clone()),
                            turn,
                            checkpoint: Value::Null,
                            stopping: false,
                            compact,
                        };
                        self.active_turn = Some(active.clone());
                        return Ok(Some(Effect::DispatchTurn {
                            active,
                            project_root: self.project_root.clone(),
                        }));
                    }
                    QueueHead::Routine(run_id) => {
                        self.routines.retain(|id| id != &run_id);
                        self.remove_rank("routine", &run_id);
                        self.active_routine = Some(run_id.clone());
                        return Ok(Some(Effect::StartRoutine { run_id }));
                    }
                    QueueHead::Scheduled(_) => return Err(QueueError::StaleTicket),
                }
            }
            Command::RoutineFinished(id) if self.active_routine.as_ref() == Some(&id) => {
                self.active_routine = None;
            }
            Command::Checkpoint {
                dispatch_id,
                checkpoint,
            } => {
                if let Some(active) = self
                    .active_turn
                    .as_mut()
                    .filter(|turn| turn.dispatch_id == dispatch_id)
                {
                    active.checkpoint = checkpoint;
                }
            }
            Command::Finish {
                dispatch_id,
                outcome,
            } => {
                if self
                    .active_turn
                    .as_ref()
                    .is_some_and(|turn| turn.dispatch_id == dispatch_id)
                {
                    self.active_turn = None;
                    if outcome != TurnOutcome::Done && self.has_pending() {
                        self.turn_queue.paused = true;
                    }
                }
            }
            Command::Stop => {
                if self.has_pending() {
                    self.turn_queue.paused = true;
                }
                if let Some(active) = self.active_turn.as_mut().filter(|active| !active.stopping) {
                    active.stopping = true;
                    return Ok(Some(Effect::StopTurn {
                        dispatch_id: active.dispatch_id,
                    }));
                }
            }
            Command::CrashReconcile {
                continue_after_crash,
                recovery_id,
            } => {
                self.editing.clear();
                if !continue_after_crash {
                    let mut removed = Vec::new();
                    self.turn_queue.turns.retain(|turn| {
                        if turn.restart_recovery {
                            removed.push(turn.id.clone());
                        }
                        !turn.restart_recovery
                    });
                    for id in removed {
                        self.remove_rank("turn", &id);
                    }
                }
                if let Some(active) = self.active_turn.take() {
                    if continue_after_crash && !active.stopping && !active.compact {
                        if let Some(model_id) = active
                            .model_id
                            .as_deref()
                            .filter(|id| !id.is_empty() && *id != "auto")
                        {
                            self.check_turn_id(&recovery_id)?;
                            self.turn_queue
                                .order
                                .insert(0, format!("turn:{recovery_id}"));
                            self.turn_queue.turns.insert(
                                0,
                                QueuedTurn {
                                    id: recovery_id,
                                    text: "continue".to_owned(),
                                    model_id: Some(model_id.to_owned()),
                                    plan_mode: active.turn.plan_mode,
                                    verify: active.turn.verify,
                                    restart_recovery: true,
                                    ..QueuedTurn::default()
                                },
                            );
                        } else if self.has_pending() {
                            self.turn_queue.paused = true;
                        }
                    }
                    self.interrupted_turn = Some(active);
                }
            }
            _ => {}
        }
        Ok(None)
    }

    fn record_handoff(&mut self, id: &str) -> Result<(), QueueError> {
        if !self.handed_off.insert(id.to_owned()) {
            return Err(QueueError::InvalidId(id.to_owned()));
        }
        self.scheduled.retain(|pending| pending != id);
        Ok(())
    }

    fn has_pending(&self) -> bool {
        !self.turn_queue.turns.is_empty() || !self.scheduled.is_empty() || !self.routines.is_empty()
    }

    fn check_turn_id(&self, id: &str) -> Result<(), QueueError> {
        if !valid_id(id)
            || self.turn_queue.turns.iter().any(|turn| turn.id == id)
            || self
                .active_turn
                .as_ref()
                .is_some_and(|active| active.turn.id == id)
        {
            return Err(QueueError::InvalidId(id.to_owned()));
        }
        Ok(())
    }

    fn check_ticket(&self, ticket: &StartTicket) -> Result<(), QueueError> {
        if self.next_start().as_ref() == Some(ticket) {
            Ok(())
        } else {
            Err(QueueError::StaleTicket)
        }
    }

    fn find_turn(&mut self, id: &str) -> Result<&mut QueuedTurn, QueueError> {
        self.turn_queue
            .turns
            .iter_mut()
            .find(|turn| turn.id == id)
            .ok_or_else(|| QueueError::UnknownItem(id.to_owned()))
    }

    fn remove_turn(&mut self, id: &str) -> Result<QueuedTurn, QueueError> {
        let index = self
            .turn_queue
            .turns
            .iter()
            .position(|turn| turn.id == id)
            .ok_or_else(|| QueueError::UnknownItem(id.to_owned()))?;
        let turn = self.turn_queue.turns.remove(index);
        self.remove_rank(if turn.scheduled { "scheduled" } else { "turn" }, id);
        self.editing.remove(id);
        Ok(turn)
    }

    fn remove_rank(&mut self, kind: &str, id: &str) {
        self.turn_queue
            .order
            .retain(|key| key.split_once(':') != Some((kind, id)));
    }

    fn rank_pending(&mut self) {
        let keys = self
            .scheduled
            .iter()
            .map(|id| format!("scheduled:{id}"))
            .chain(self.turn_queue.turns.iter().map(|turn| {
                let prefix = if turn.scheduled { "scheduled" } else { "turn" };
                format!("{prefix}:{}", turn.id)
            }))
            .chain(self.routines.iter().map(|id| format!("routine:{id}")));
        for key in keys {
            if !self.turn_queue.order.contains(&key) {
                self.turn_queue.order.push(key);
            }
        }
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && !id.contains(char::is_whitespace)
}

fn clean_order(order: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    order
        .into_iter()
        .filter(|key| {
            key.split_once(':').is_some_and(|(kind, id)| {
                matches!(kind, "turn" | "scheduled" | "routine") && valid_id(id)
            }) && seen.insert(key.clone())
        })
        .take(200)
        .collect()
}
