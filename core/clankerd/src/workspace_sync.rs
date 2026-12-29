//! Real-time multi-device workspace sync for Clanker Controller:
//! - Per-chat prompt queues (item-level LWW + tombstones + order + paused clock)
//! - Per-chat composer drafts (per-chat LWW with clear propagation)
//! - Scheduled prompts (`scheduler-queue.json`, task-level LWW + tombstones + execution ownership)
//! - Live device presence (RAM-only with 45s TTL, zero disk writes)
//!
//! All durable domains persist atomically to `<shelf>/workspace.json` only when mutated, and share a
//! single monotonic revision + `Condvar` wakeup so laptops, desktops, and `hub-web` phones receive
//! compact delta pushes in <50 ms with near-zero idle bandwidth.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::Path;

use clanker_core::chat_store::write_json_atomic_ref;
use clanker_protocol::RpcError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::hub_shelf::{compress_json, is_chat_id, ERR_SHELF};

pub const MAX_WORKSPACE_WAIT_MS: u64 = 25_000;
const PRESENCE_TTL_MS: u64 = 45_000;
const TOMBSTONE_TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;
const COMPLETED_TASK_TTL_MS: u64 = 30 * 24 * 60 * 60 * 1000;
const MAX_TEXT_BYTES: usize = 64 * 1024;
const MAX_TITLE_BYTES: usize = 512;
const MAX_QUEUED_CHATS: usize = 256;
const MAX_TURNS_PER_CHAT: usize = 128;
const MAX_DRAFTS: usize = 256;
const MAX_SCHEDULED_TASKS: usize = 200;
const MAX_PRESENCE_PEERS: usize = 32;
const MAX_ATTACHMENTS_META: usize = 16;

fn wrong(text: &str) -> RpcError {
    RpcError::new(ERR_SHELF, text)
}

fn failed(e: impl std::fmt::Display) -> RpcError {
    wrong(&e.to_string())
}

fn cap_utf8(s: &mut String, max_bytes: usize) {
    if s.len() <= max_bytes {
        return;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s.truncate(end);
}

fn cap_opt(opt: &mut Option<String>, max_bytes: usize) {
    if let Some(s) = opt {
        cap_utf8(s, max_bytes);
        if s.is_empty() {
            *opt = None;
        }
    }
}

fn is_false(v: &bool) -> bool {
    !*v
}

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncedAttachmentMeta {
    pub name: String,
    #[serde(skip_serializing_if = "is_zero_u64")]
    pub size: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub mime_type: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub origin_device: String,
}

fn sanitize_attachments(mut list: Vec<SyncedAttachmentMeta>) -> Vec<SyncedAttachmentMeta> {
    list.truncate(MAX_ATTACHMENTS_META);
    for a in &mut list {
        cap_utf8(&mut a.name, 256);
        cap_utf8(&mut a.mime_type, 128);
        cap_utf8(&mut a.origin_device, 80);
    }
    list.retain(|a| !a.name.is_empty());
    list
}

// --- Prompt Queue -----------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncedQueueTurn {
    pub id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub plan_mode: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub pause_before: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub priority: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place_platform: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<SyncedAttachmentMeta>,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "is_false")]
    pub deleted: bool,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub deleted_at: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub computer: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub device: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncedChatQueue {
    pub chat_id: String,
    pub turns: BTreeMap<String, SyncedQueueTurn>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub order: Vec<String>,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub order_at: u64,
    #[serde(default, skip_serializing_if = "is_false")]
    pub paused: bool,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub paused_at: u64,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub rev: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub computer: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub device: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct QueuePatch {
    pub chat_id: String,
    pub turns: Vec<SyncedQueueTurn>,
    pub order: Option<Vec<String>>,
    pub order_at: Option<u64>,
    pub paused: Option<bool>,
    pub paused_at: Option<u64>,
    /// When true, replaces attachment metadata even if empty; default false preserves existing metadata when phones edit text.
    pub replace_attachments: bool,
}

// --- Drafts -----------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncedDraft {
    pub chat_id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub rev: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub computer: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub device: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DraftPatch {
    pub chat_id: String,
    pub text: String,
    pub updated_at: Option<u64>,
}

// --- Scheduled Prompts (`scheduler-queue.json`) -----------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncedScheduledTask {
    pub id: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_window: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    pub prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_title: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<SyncedAttachmentMeta>,
    pub dispatch_trigger: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dispatch_time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_before: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub from_limit: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub unrun: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub manual: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub pause_before: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recurrence: Option<Value>,
    pub status: String,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub retry_count: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dispatched_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_preview: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interrupted_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interrupted_reason: Option<String>,
    /// Execution owner computer id (`""` when created from `hub-web`, claimable by a hub PC).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub owner_computer: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub owner_device: String,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "is_false")]
    pub deleted: bool,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub deleted_at: u64,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub rev: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub computer: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub device: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncedScheduler {
    pub tasks: BTreeMap<String, SyncedScheduledTask>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub order: Vec<String>,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub order_at: u64,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub rev: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SchedulerPatch {
    pub tasks: Vec<SyncedScheduledTask>,
    pub order: Option<Vec<String>>,
    pub order_at: Option<u64>,
    pub replace_attachments: bool,
}

// --- Ephemeral Live Presence (RAM-only) -------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PresenceEntry {
    pub computer: String,
    pub device: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub platform: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub chat_id: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub typing: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editing_queue_id: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub active_at: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PresencePatch {
    pub platform: Option<String>,
    pub chat_id: Option<String>,
    pub typing: Option<bool>,
    pub editing_queue_id: Option<String>,
    pub clear: bool,
}

// --- Put / Poll Requests ----------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspacePut {
    pub computer: String,
    pub device: String,
    #[serde(default)]
    pub queues: Vec<QueuePatch>,
    #[serde(default)]
    pub drafts: Vec<DraftPatch>,
    #[serde(default)]
    pub scheduler: Option<SchedulerPatch>,
    #[serde(default)]
    pub presence: Option<PresencePatch>,
}

// --- Store ------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PersistedWorkspace {
    rev: u64,
    queues: HashMap<String, SyncedChatQueue>,
    drafts: HashMap<String, SyncedDraft>,
    scheduler: SyncedScheduler,
}

#[derive(Default)]
pub struct WorkspaceStore {
    epoch: String,
    durable: PersistedWorkspace,
    presence_rev: u64,
    presence: HashMap<String, PresenceEntry>,
}

impl WorkspaceStore {
    pub fn load(file: &Path) -> Self {
        let mut durable = fs::read(file)
            .ok()
            .and_then(|raw| serde_json::from_slice::<PersistedWorkspace>(&raw).ok())
            .unwrap_or_default();
        if durable.rev == 0
            && (!durable.queues.is_empty()
                || !durable.drafts.is_empty()
                || !durable.scheduler.tasks.is_empty())
        {
            durable.rev = 1;
        }
        let mut store = Self {
            epoch: String::new(),
            durable,
            presence_rev: 1,
            presence: HashMap::new(),
        };
        store.ensure_epoch();
        store
    }

    pub fn ensure_epoch(&mut self) {
        if self.epoch.is_empty() {
            self.epoch = crate::auth::Token::generate()
                .map(|t| t.expose()[..12].to_owned())
                .unwrap_or_else(|_| format!("{:x}", crate::state::now_unix_ms()));
            if self.durable.rev == 0 {
                self.durable.rev = 1;
            }
            if self.presence_rev == 0 {
                self.presence_rev = 1;
            }
        }
    }

    pub fn epoch(&self) -> &str {
        &self.epoch
    }

    pub fn rev(&self) -> u64 {
        self.durable.rev
    }

    pub fn presence_rev(&self) -> u64 {
        self.presence_rev
    }

    pub fn prune_presence(&mut self, now: u64) -> bool {
        let before = self.presence.len();
        self.presence
            .retain(|_, p| now.saturating_sub(p.active_at) <= PRESENCE_TTL_MS);
        let removed = self.presence.len() != before;
        if removed {
            self.presence_rev += 1;
        }
        removed
    }

    fn prune_durable(&mut self, now: u64) {
        for q in self.durable.queues.values_mut() {
            q.turns.retain(|_, t| {
                !t.deleted || now.saturating_sub(t.deleted_at.max(t.updated_at)) <= TOMBSTONE_TTL_MS
            });
            while q.turns.len() > MAX_TURNS_PER_CHAT {
                if let Some(oldest) = q
                    .turns
                    .iter()
                    .min_by_key(|(_, t)| (if t.deleted { 0u8 } else { 1u8 }, t.updated_at))
                    .map(|(k, _)| k.clone())
                {
                    q.turns.remove(&oldest);
                } else {
                    break;
                }
            }
        }
        self.durable.queues.retain(|_, q| {
            !q.turns.is_empty() || q.paused || now.saturating_sub(q.updated_at) <= TOMBSTONE_TTL_MS
        });
        while self.durable.queues.len() > MAX_QUEUED_CHATS {
            if let Some(oldest) = self
                .durable
                .queues
                .iter()
                .min_by_key(|(_, q)| q.updated_at)
                .map(|(k, _)| k.clone())
            {
                self.durable.queues.remove(&oldest);
            } else {
                break;
            }
        }

        self.durable.drafts.retain(|_, d| {
            !d.text.is_empty() || now.saturating_sub(d.updated_at) <= TOMBSTONE_TTL_MS
        });
        while self.durable.drafts.len() > MAX_DRAFTS {
            if let Some(oldest) = self
                .durable
                .drafts
                .iter()
                .min_by_key(|(_, d)| d.updated_at)
                .map(|(k, _)| k.clone())
            {
                self.durable.drafts.remove(&oldest);
            } else {
                break;
            }
        }

        self.durable.scheduler.tasks.retain(|_, t| {
            if t.deleted {
                return now.saturating_sub(t.deleted_at.max(t.updated_at)) <= TOMBSTONE_TTL_MS;
            }
            if matches!(t.status.as_str(), "done" | "cancelled") {
                return now.saturating_sub(t.updated_at) <= COMPLETED_TASK_TTL_MS;
            }
            true
        });
        while self.durable.scheduler.tasks.len() > MAX_SCHEDULED_TASKS {
            if let Some(oldest) = self
                .durable
                .scheduler
                .tasks
                .iter()
                .min_by_key(|(_, t)| {
                    (
                        if t.deleted || matches!(t.status.as_str(), "done" | "cancelled") {
                            0u8
                        } else {
                            1u8
                        },
                        t.updated_at,
                    )
                })
                .map(|(k, _)| k.clone())
            {
                self.durable.scheduler.tasks.remove(&oldest);
            } else {
                break;
            }
        }
    }

    /// Applies an incremental put patch. Returns `(durable_changed, presence_changed)`.
    pub fn apply_put(
        &mut self,
        put: WorkspacePut,
        now: u64,
        file: &Path,
    ) -> Result<(bool, bool), RpcError> {
        self.ensure_epoch();
        let mut presence_changed = self.prune_presence(now);
        let mut durable_changed = false;

        let mut computer = put.computer;
        cap_utf8(&mut computer, 64);
        let mut device = put.device;
        cap_utf8(&mut device, 80);

        let next_rev = self.durable.rev + 1;

        for patch in put.queues {
            if !is_chat_id(&patch.chat_id) {
                continue;
            }
            if self.apply_queue_patch(patch, &computer, &device, now, next_rev) {
                durable_changed = true;
            }
        }

        for patch in put.drafts {
            if !is_chat_id(&patch.chat_id) {
                continue;
            }
            if self.apply_draft_patch(patch, &computer, &device, now, next_rev) {
                durable_changed = true;
            }
        }

        if let Some(sched_patch) = put.scheduler {
            if self.apply_scheduler_patch(sched_patch, &computer, &device, now, next_rev) {
                durable_changed = true;
            }
        }

        if let Some(pres) = put.presence {
            if !computer.is_empty() && self.apply_presence_patch(pres, &computer, &device, now) {
                presence_changed = true;
            }
        }

        if durable_changed {
            self.durable.rev = next_rev;
            self.prune_durable(now);
            write_json_atomic_ref(file, &self.durable).map_err(failed)?;
        }

        Ok((durable_changed, presence_changed))
    }

    fn apply_queue_patch(
        &mut self,
        patch: QueuePatch,
        computer: &str,
        device: &str,
        now: u64,
        next_rev: u64,
    ) -> bool {
        let entry = self
            .durable
            .queues
            .entry(patch.chat_id.clone())
            .or_insert_with(|| SyncedChatQueue {
                chat_id: patch.chat_id.clone(),
                ..SyncedChatQueue::default()
            });
        let mut changed = false;

        for mut incoming in patch.turns {
            cap_utf8(&mut incoming.id, 128);
            if incoming.id.is_empty() {
                continue;
            }
            cap_utf8(&mut incoming.text, MAX_TEXT_BYTES);
            cap_opt(&mut incoming.prompt_title, MAX_TITLE_BYTES);
            cap_opt(&mut incoming.model_id, 128);
            cap_opt(&mut incoming.place_id, 128);
            cap_opt(&mut incoming.place_label, 128);
            cap_opt(&mut incoming.place_platform, 64);
            incoming.attachments = sanitize_attachments(incoming.attachments);
            if incoming.updated_at == 0 {
                incoming.updated_at = now;
            }
            if incoming.deleted && incoming.deleted_at == 0 {
                incoming.deleted_at = incoming.updated_at;
            }
            if incoming.computer.is_empty() {
                incoming.computer = computer.to_owned();
            }
            if incoming.device.is_empty() {
                incoming.device = device.to_owned();
            }

            if let Some(existing) = entry.turns.get(&incoming.id) {
                let existing_ts = existing.updated_at.max(existing.deleted_at);
                let incoming_ts = incoming.updated_at.max(incoming.deleted_at);
                if incoming_ts < existing_ts {
                    continue;
                }
                if existing.deleted
                    && !incoming.deleted
                    && incoming.updated_at <= existing.deleted_at
                {
                    continue;
                }
                // Preserve attachment metadata if a remote device (e.g. phone) only edited text.
                if !patch.replace_attachments
                    && !incoming.deleted
                    && incoming.attachments.is_empty()
                    && !existing.attachments.is_empty()
                {
                    incoming.attachments = existing.attachments.clone();
                }
                if existing == &incoming {
                    continue;
                }
            } else if incoming.deleted && incoming.text.is_empty() {
                // Record a lightweight tombstone even if unknown so stale peers can't resurrect it.
                incoming.updated_at = incoming.updated_at.max(incoming.deleted_at);
            }
            entry.turns.insert(incoming.id.clone(), incoming);
            changed = true;
        }

        if let Some(mut order) = patch.order {
            order.truncate(MAX_TURNS_PER_CHAT * 2);
            for item in &mut order {
                cap_utf8(item, 140);
            }
            order.retain(|s| !s.is_empty());
            let order_at = patch.order_at.unwrap_or(now);
            if order_at >= entry.order_at && order != entry.order {
                entry.order = order;
                entry.order_at = order_at;
                changed = true;
            }
        }

        if let Some(paused) = patch.paused {
            let paused_at = patch.paused_at.unwrap_or(now);
            if paused_at >= entry.paused_at && paused != entry.paused {
                entry.paused = paused;
                entry.paused_at = paused_at;
                changed = true;
            }
        }

        if changed {
            entry.updated_at = now;
            entry.rev = next_rev;
            if !computer.is_empty() {
                entry.computer = computer.to_owned();
            }
            if !device.is_empty() {
                entry.device = device.to_owned();
            }
        }
        changed
    }

    fn apply_draft_patch(
        &mut self,
        mut patch: DraftPatch,
        computer: &str,
        device: &str,
        now: u64,
        next_rev: u64,
    ) -> bool {
        cap_utf8(&mut patch.text, MAX_TEXT_BYTES);
        let ts = patch.updated_at.unwrap_or(now);
        if let Some(existing) = self.durable.drafts.get(&patch.chat_id) {
            if ts < existing.updated_at || existing.text == patch.text {
                return false;
            }
        } else if patch.text.is_empty() {
            return false;
        }
        self.durable.drafts.insert(
            patch.chat_id.clone(),
            SyncedDraft {
                chat_id: patch.chat_id,
                text: patch.text,
                updated_at: ts,
                rev: next_rev,
                computer: computer.to_owned(),
                device: device.to_owned(),
            },
        );
        true
    }

    fn apply_scheduler_patch(
        &mut self,
        patch: SchedulerPatch,
        computer: &str,
        device: &str,
        now: u64,
        next_rev: u64,
    ) -> bool {
        let mut changed = false;

        for mut incoming in patch.tasks {
            cap_utf8(&mut incoming.id, 128);
            if incoming.id.is_empty() {
                continue;
            }
            cap_utf8(&mut incoming.prompt, MAX_TEXT_BYTES);
            cap_opt(&mut incoming.prompt_title, MAX_TITLE_BYTES);
            cap_utf8(&mut incoming.model, 64);
            cap_opt(&mut incoming.model_id, 128);
            cap_opt(&mut incoming.reset_window, 32);
            cap_opt(&mut incoming.reset_agent, 64);
            cap_opt(&mut incoming.project_id, 128);
            cap_opt(&mut incoming.chat_id, 128);
            cap_utf8(&mut incoming.dispatch_trigger, 32);
            cap_opt(&mut incoming.dispatch_time, 64);
            cap_opt(&mut incoming.not_before, 64);
            cap_utf8(&mut incoming.status, 32);
            cap_utf8(&mut incoming.created_at, 64);
            cap_opt(&mut incoming.dispatched_at, 64);
            cap_opt(&mut incoming.completed_at, 64);
            cap_opt(&mut incoming.output_preview, 1024);
            cap_opt(&mut incoming.error, 1024);
            cap_opt(&mut incoming.retry_after, 64);
            cap_opt(&mut incoming.interrupted_at, 64);
            cap_opt(&mut incoming.interrupted_reason, 512);
            cap_utf8(&mut incoming.owner_computer, 64);
            cap_utf8(&mut incoming.owner_device, 80);
            incoming.attachments = sanitize_attachments(incoming.attachments);

            if incoming.updated_at == 0 {
                incoming.updated_at = now;
            }
            if incoming.deleted && incoming.deleted_at == 0 {
                incoming.deleted_at = incoming.updated_at;
            }
            if incoming.computer.is_empty() {
                incoming.computer = computer.to_owned();
            }
            if incoming.device.is_empty() {
                incoming.device = device.to_owned();
            }

            if let Some(existing) = self.durable.scheduler.tasks.get(&incoming.id) {
                let existing_ts = existing.updated_at.max(existing.deleted_at);
                let incoming_ts = incoming.updated_at.max(incoming.deleted_at);
                if incoming_ts < existing_ts {
                    continue;
                }
                if existing.deleted
                    && !incoming.deleted
                    && incoming.updated_at <= existing.deleted_at
                {
                    continue;
                }
                // Preserve execution ownership & attachments when another device/phone edits prompt text.
                if incoming.owner_computer.is_empty() && !existing.owner_computer.is_empty() {
                    incoming.owner_computer = existing.owner_computer.clone();
                    if incoming.owner_device.is_empty() {
                        incoming.owner_device = existing.owner_device.clone();
                    }
                }
                if !patch.replace_attachments
                    && !incoming.deleted
                    && incoming.attachments.is_empty()
                    && !existing.attachments.is_empty()
                {
                    incoming.attachments = existing.attachments.clone();
                }
                if incoming.created_at.is_empty() {
                    incoming.created_at = existing.created_at.clone();
                }
                if incoming.model.is_empty() {
                    incoming.model = existing.model.clone();
                }
                if incoming.dispatch_trigger.is_empty() {
                    incoming.dispatch_trigger = existing.dispatch_trigger.clone();
                }
                if incoming.status.is_empty() {
                    incoming.status = existing.status.clone();
                }
                let mut cmp = incoming.clone();
                cmp.rev = existing.rev;
                if existing == &cmp {
                    continue;
                }
            } else {
                if incoming.model.is_empty() {
                    incoming.model = "auto".to_owned();
                }
                if incoming.dispatch_trigger.is_empty() {
                    incoming.dispatch_trigger = "quota-reset".to_owned();
                }
                if incoming.status.is_empty() {
                    incoming.status = if incoming.deleted {
                        "cancelled".to_owned()
                    } else {
                        "pending".to_owned()
                    };
                }
            }

            incoming.rev = next_rev;
            self.durable
                .scheduler
                .tasks
                .insert(incoming.id.clone(), incoming);
            changed = true;
        }

        if let Some(mut order) = patch.order {
            order.truncate(MAX_SCHEDULED_TASKS);
            for id in &mut order {
                cap_utf8(id, 128);
            }
            order.retain(|s| !s.is_empty());
            let order_at = patch.order_at.unwrap_or(now);
            if order_at >= self.durable.scheduler.order_at && order != self.durable.scheduler.order
            {
                self.durable.scheduler.order = order;
                self.durable.scheduler.order_at = order_at;
                changed = true;
            }
        }

        if changed {
            self.durable.scheduler.rev = next_rev;
        }
        changed
    }

    fn apply_presence_patch(
        &mut self,
        patch: PresencePatch,
        computer: &str,
        device: &str,
        now: u64,
    ) -> bool {
        if patch.clear {
            if self.presence.remove(computer).is_some() {
                self.presence_rev += 1;
                return true;
            }
            return false;
        }
        if !self.presence.contains_key(computer) && self.presence.len() >= MAX_PRESENCE_PEERS {
            if let Some(oldest) = self
                .presence
                .iter()
                .min_by_key(|(_, p)| p.active_at)
                .map(|(k, _)| k.clone())
            {
                self.presence.remove(&oldest);
            }
        }
        let mut chat_id = patch.chat_id.unwrap_or_default();
        if !chat_id.is_empty() && !is_chat_id(&chat_id) {
            chat_id.clear();
        }
        let mut platform = patch.platform.unwrap_or_default();
        cap_utf8(&mut platform, 32);
        let mut editing_queue_id = patch.editing_queue_id;
        cap_opt(&mut editing_queue_id, 128);
        let typing = patch.typing.unwrap_or(false);

        let next = PresenceEntry {
            computer: computer.to_owned(),
            device: device.to_owned(),
            platform,
            chat_id,
            typing,
            editing_queue_id,
            active_at: now,
        };
        let meaningful_change = self.presence.get(computer).is_none_or(|prev| {
            prev.device != next.device
                || prev.platform != next.platform
                || prev.chat_id != next.chat_id
                || prev.typing != next.typing
                || prev.editing_queue_id != next.editing_queue_id
        });
        self.presence.insert(computer.to_owned(), next);
        if meaningful_change {
            self.presence_rev += 1;
        }
        meaningful_change
    }

    /// Builds a delta poll response. Returns `unchanged: true` (~75 bytes) when nothing changed.
    pub fn build_poll_response(
        &self,
        since: Option<u64>,
        presence_since: Option<u64>,
        epoch: Option<&str>,
        computer: &str,
        z: bool,
    ) -> Result<Value, RpcError> {
        let same_epoch = epoch == Some(self.epoch.as_str());
        let durable_unchanged = same_epoch && since == Some(self.durable.rev);
        let presence_unchanged = same_epoch && presence_since == Some(self.presence_rev);
        if durable_unchanged && presence_unchanged {
            return Ok(json!({
                "rev": self.durable.rev,
                "presenceRev": self.presence_rev,
                "epoch": self.epoch,
                "unchanged": true,
            }));
        }

        let base_rev = if same_epoch { since.unwrap_or(0) } else { 0 };
        let mut delta = serde_json::Map::new();

        if !durable_unchanged {
            let queues: BTreeMap<&String, &SyncedChatQueue> = self
                .durable
                .queues
                .iter()
                .filter(|(_, q)| q.rev > base_rev)
                .collect();
            if !queues.is_empty() {
                delta.insert(
                    "queues".into(),
                    serde_json::to_value(queues).map_err(failed)?,
                );
            }
            let drafts: BTreeMap<&String, &SyncedDraft> = self
                .durable
                .drafts
                .iter()
                .filter(|(_, d)| d.rev > base_rev)
                .collect();
            if !drafts.is_empty() {
                delta.insert(
                    "drafts".into(),
                    serde_json::to_value(drafts).map_err(failed)?,
                );
            }
            if self.durable.scheduler.rev > base_rev {
                let tasks: Vec<&SyncedScheduledTask> = self
                    .durable
                    .scheduler
                    .tasks
                    .values()
                    .filter(|t| t.rev > base_rev)
                    .collect();
                delta.insert(
                    "scheduler".into(),
                    json!({
                        "rev": self.durable.scheduler.rev,
                        "order": self.durable.scheduler.order,
                        "orderAt": self.durable.scheduler.order_at,
                        "tasks": tasks,
                    }),
                );
            }
        }

        if !presence_unchanged || !same_epoch {
            let peers: Vec<&PresenceEntry> = self
                .presence
                .values()
                .filter(|p| computer.is_empty() || p.computer != computer)
                .collect();
            delta.insert(
                "presence".into(),
                serde_json::to_value(peers).map_err(failed)?,
            );
        }

        let mut out = json!({
            "rev": self.durable.rev,
            "presenceRev": self.presence_rev,
            "epoch": self.epoch,
            "unchanged": false,
        });
        let delta_val = Value::Object(delta);
        if z {
            if let Ok(raw) = serde_json::to_vec(&delta_val) {
                if let Some(packed) = compress_json(&raw) {
                    out["deltaZ"] = Value::String(packed);
                    return Ok(out);
                }
            }
        }
        out["delta"] = delta_val;
        Ok(out)
    }

    /// Compact snapshot tailored for `hub-web` (SSE `workspace` event and `GET /api/workspace`).
    pub fn web_snapshot(&self, active_chat: Option<&str>, self_computer: &str) -> Value {
        let mut queues_out = serde_json::Map::new();
        let mut queue_counts = serde_json::Map::new();
        for (cid, q) in &self.durable.queues {
            let active_turns: Vec<&SyncedQueueTurn> = ordered_turns(q);
            if !active_turns.is_empty() || q.paused {
                queue_counts.insert(cid.clone(), json!(active_turns.len()));
            }
            if (active_chat.is_none() || active_chat == Some(cid.as_str()))
                && (!active_turns.is_empty() || q.paused)
            {
                queues_out.insert(
                    cid.clone(),
                    json!({
                        "chatId": cid,
                        "paused": q.paused,
                        "pausedAt": q.paused_at,
                        "order": q.order,
                        "orderAt": q.order_at,
                        "rev": q.rev,
                        "turns": active_turns,
                    }),
                );
            }
        }

        let draft = active_chat
            .and_then(|cid| self.durable.drafts.get(cid))
            .filter(|d| !d.text.is_empty())
            .cloned();

        let sched_tasks: Vec<&SyncedScheduledTask> = ordered_scheduled(&self.durable.scheduler);
        let presence: Vec<&PresenceEntry> = self
            .presence
            .values()
            .filter(|p| self_computer.is_empty() || p.computer != self_computer)
            .collect();

        json!({
            "rev": self.durable.rev,
            "presenceRev": self.presence_rev,
            "queueCounts": queue_counts,
            "queues": queues_out,
            "draft": draft,
            "scheduler": {
                "rev": self.durable.scheduler.rev,
                "order": self.durable.scheduler.order,
                "orderAt": self.durable.scheduler.order_at,
                "tasks": sched_tasks,
            },
            "presence": presence,
        })
    }
}

fn ordered_turns(q: &SyncedChatQueue) -> Vec<&SyncedQueueTurn> {
    let mut out = Vec::new();
    let mut seen = HashMap::<&str, ()>::new();
    for key in &q.order {
        let id = key.strip_prefix("turn:").unwrap_or(key.as_str());
        if let Some(t) = q.turns.get(id).filter(|t| !t.deleted) {
            if seen.insert(t.id.as_str(), ()).is_none() {
                out.push(t);
            }
        }
    }
    let mut rest: Vec<&SyncedQueueTurn> = q
        .turns
        .values()
        .filter(|t| !t.deleted && !seen.contains_key(t.id.as_str()))
        .collect();
    rest.sort_by_key(|t| (t.updated_at, t.id.as_str()));
    out.extend(rest);
    out
}

fn ordered_scheduled(sched: &SyncedScheduler) -> Vec<&SyncedScheduledTask> {
    let mut out = Vec::new();
    let mut seen = HashMap::<&str, ()>::new();
    for id in &sched.order {
        if let Some(t) = sched.tasks.get(id.as_str()).filter(|t| !t.deleted) {
            if seen.insert(t.id.as_str(), ()).is_none() {
                out.push(t);
            }
        }
    }
    let mut rest: Vec<&SyncedScheduledTask> = sched
        .tasks
        .values()
        .filter(|t| !t.deleted && !seen.contains_key(t.id.as_str()))
        .collect();
    rest.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    out.extend(rest);
    out
}
