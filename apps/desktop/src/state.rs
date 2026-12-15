//! Client-side desktop state reducer driven by `clanker_protocol::StreamEvent`
//! and `clanker_client` shared session RPCs.
//!
//! Pure Rust (zero GUI dependencies) so every streaming transition, composer
//! interaction, queued prompt dispatch, approval lifecycle, idempotent replay,
//! diff/3D preview card extraction, routine status projection, and inert HTML
//! share export is unit-tested headlessly on every CI runner.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

use clanker_client::{AttachSessionResult, SessionSummary};
use clanker_protocol::events::{
    PlanStatus, StreamEvent, ToolContentBlock, ToolEndPayload, ToolLocation, ToolProgressPayload,
    ToolStartPayload,
};
use clanker_protocol::Envelope;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::preview::{classify_asset, PreviewError, PreviewKind, PreviewSurface, ThumbnailState};

const MAX_DIFF_PREVIEW_LINES: usize = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ThemeMode {
    Ink,
    Paper,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum MessageRole {
    User,
    Assistant,
    Thought,
    Tool {
        tool_id: Option<String>,
        name: String,
        done: bool,
        failed: bool,
    },
    Notice,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TranscriptItem {
    pub role: MessageRole,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingApproval {
    pub action_id: String,
    pub tool_name: String,
    pub command: Option<String>,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default = "default_true")]
    pub can_always_allow: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffCard {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_id: Option<String>,
    pub file: String,
    pub added: usize,
    pub removed: usize,
    pub preview_lines: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_index: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreviewCard {
    pub path: PathBuf,
    pub display_name: String,
    pub kind: PreviewKind,
    pub thumbnail: ThumbnailState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_index: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoutineState {
    Pending,
    Running,
    Completed,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoutineStatus {
    pub lane_id: String,
    pub title: String,
    pub state: RoutineState,
    pub completed_steps: usize,
    pub total_steps: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueuedPrompt {
    pub id: String,
    pub chat_id: String,
    pub text: String,
    pub model_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ComposerSubmission {
    SendNow {
        chat_id: String,
        text: String,
        model_id: String,
    },
    Queued(QueuedPrompt),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelChoice {
    pub id: String,
    pub label: String,
    pub provider: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatSession {
    pub id: String,
    pub title: String,
    pub project_root: String,
    pub model_id: String,
    pub running: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default)]
    pub subscribers: usize,
    #[serde(default)]
    pub buffered_events: usize,
    #[serde(default)]
    pub remote_session: bool,
    #[serde(default)]
    pub remote_pending_approvals: usize,
    pub items: Vec<TranscriptItem>,
    pub pending_approvals: Vec<PendingApproval>,
    pub diff_cards: Vec<DiffCard>,
    pub preview_cards: Vec<PreviewCard>,
    pub total_tokens: Option<u64>,
    #[serde(skip)]
    turn_base_items: usize,
    #[serde(skip)]
    turn_base_diffs: usize,
    #[serde(skip)]
    turn_base_previews: usize,
    #[serde(skip)]
    applied_turn_key: Option<String>,
}

impl ChatSession {
    pub fn new(
        id: impl Into<String>,
        title: impl Into<String>,
        project_root: impl Into<String>,
    ) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            project_root: project_root.into(),
            model_id: "auto".into(),
            running: false,
            active_turn_id: None,
            agent: None,
            subscribers: 0,
            buffered_events: 0,
            remote_session: false,
            remote_pending_approvals: 0,
            items: Vec::new(),
            pending_approvals: Vec::new(),
            diff_cards: Vec::new(),
            preview_cards: Vec::new(),
            total_tokens: None,
            turn_base_items: 0,
            turn_base_diffs: 0,
            turn_base_previews: 0,
            applied_turn_key: None,
        }
    }

    pub fn push_user_prompt(&mut self, text: impl Into<String>) {
        let prompt = text.into();
        if self.items.is_empty() && (self.title == "New chat" || self.title == self.id) {
            let trimmed: String = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
            if !trimmed.is_empty() {
                self.title = trimmed.chars().take(54).collect();
            }
        }
        let item_index = self.items.len();
        self.scan_text_for_previews(&prompt, Some(item_index));
        self.items.push(TranscriptItem {
            role: MessageRole::User,
            text: prompt,
        });
        self.running = true;
        self.turn_base_items = self.items.len();
        self.turn_base_diffs = self.diff_cards.len();
        self.turn_base_previews = self.preview_cards.len();
        self.applied_turn_key = None;
    }

    /// Returns the first pending approval awaiting user action, if any.
    pub fn primary_pending_approval(&self) -> Option<&PendingApproval> {
        self.pending_approvals.first()
    }

    /// Total pending approvals on this chat, combining attached approval payloads
    /// and `clankerd/list_sessions` summary counts for unattached background chats.
    pub fn pending_approval_count(&self) -> usize {
        self.pending_approvals
            .len()
            .max(self.remote_pending_approvals)
    }

    /// Returns `true` when this chat needs user attention (pending approval).
    pub fn needs_attention(&self) -> bool {
        self.pending_approval_count() > 0
    }

    /// Clears a pending approval locally right after the user clicks Allow/Reject.
    pub fn settle_approval_locally(&mut self, action_id: &str) -> bool {
        let before = self.pending_approvals.len();
        self.pending_approvals.retain(|p| p.action_id != action_id);
        self.remote_pending_approvals = self.pending_approvals.len();
        self.pending_approvals.len() != before
    }

    /// Resolves any relative preview path against `project_root` and refreshes
    /// cached thumbnail state via `PreviewSurface::thumbnail`.
    pub fn refresh_preview_thumbnails(&mut self, surface: &dyn PreviewSurface) {
        let root = Path::new(&self.project_root);
        for card in &mut self.preview_cards {
            let resolved = resolve_asset_path(root, &card.path);
            if let Ok(state) = surface.thumbnail(&resolved) {
                card.thumbnail = state;
            }
        }
    }

    /// Opens the interactive inspector for `asset_path` through `PreviewSurface`.
    pub fn open_preview_inspector(
        &self,
        surface: &dyn PreviewSurface,
        asset_path: &Path,
    ) -> Result<(), PreviewError> {
        let resolved = resolve_asset_path(Path::new(&self.project_root), asset_path);
        surface.open_inspector(&resolved)
    }

    /// Applies one `clanker_protocol::StreamEvent` from `clankerd` into this chat.
    pub fn apply_event(&mut self, event: &StreamEvent) {
        self.apply_event_with_turn(None, event);
    }

    /// Applies one `Envelope::Event` targeting this chat while tracking turn
    /// boundaries for idempotent reconnect replay.
    pub fn apply_event_with_turn(&mut self, turn_id: Option<&str>, event: &StreamEvent) {
        if let Some(tid) = turn_id.filter(|t| !t.trim().is_empty()) {
            match self.applied_turn_key.as_deref() {
                Some(existing) if existing == tid => {}
                Some(_) => {
                    self.turn_base_items = self.items.len();
                    self.turn_base_diffs = self.diff_cards.len();
                    self.turn_base_previews = self.preview_cards.len();
                    self.applied_turn_key = Some(tid.to_owned());
                }
                None => {
                    self.applied_turn_key = Some(tid.to_owned());
                }
            }
            self.active_turn_id = Some(tid.to_owned());
        } else if self.applied_turn_key.is_none() {
            if let Some(fp) = event_fingerprint(event) {
                self.applied_turn_key = Some(fp);
            }
        }

        match event {
            StreamEvent::Delta {
                text, model, agent, ..
            } => {
                self.running = true;
                if let Some(a) = agent {
                    self.agent = Some(a.clone());
                }
                if let Some(m) = model {
                    self.model_id = m.clone();
                }
                let item_index = if let Some(last) = self.items.last_mut() {
                    if matches!(last.role, MessageRole::Assistant) {
                        last.text.push_str(text);
                        self.items.len().saturating_sub(1)
                    } else {
                        let idx = self.items.len();
                        self.items.push(TranscriptItem {
                            role: MessageRole::Assistant,
                            text: text.clone(),
                        });
                        idx
                    }
                } else {
                    self.items.push(TranscriptItem {
                        role: MessageRole::Assistant,
                        text: text.clone(),
                    });
                    0
                };
                if let Some(item) = self.items.get(item_index) {
                    let full_text = item.text.clone();
                    self.scan_text_for_previews(&full_text, Some(item_index));
                }
            }
            StreamEvent::Thought { text, agent, .. } => {
                self.running = true;
                if let Some(a) = agent {
                    self.agent = Some(a.clone());
                }
                if let Some(last) = self.items.last_mut() {
                    if matches!(last.role, MessageRole::Thought) {
                        last.text.push_str(text);
                        return;
                    }
                }
                self.items.push(TranscriptItem {
                    role: MessageRole::Thought,
                    text: text.clone(),
                });
            }
            StreamEvent::UserMessage { text, .. } => {
                let is_dup_tail = self.items.last().is_some_and(|item| {
                    matches!(item.role, MessageRole::User) && item.text == *text
                });
                if !is_dup_tail {
                    if self.items.is_empty() && (self.title == "New chat" || self.title == self.id)
                    {
                        let trimmed: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
                        if !trimmed.is_empty() {
                            self.title = trimmed.chars().take(54).collect();
                        }
                    }
                    let item_index = self.items.len();
                    self.items.push(TranscriptItem {
                        role: MessageRole::User,
                        text: text.clone(),
                    });
                    self.scan_text_for_previews(text, Some(item_index));
                }
            }
            StreamEvent::ToolStart(payload) => {
                self.running = true;
                if let Some(a) = &payload.agent {
                    self.agent = Some(a.clone());
                }
                let summary = payload
                    .title
                    .clone()
                    .or_else(|| payload.command.clone())
                    .or_else(|| payload.file.clone())
                    .unwrap_or_default();
                let item_index = self.items.len();
                self.items.push(TranscriptItem {
                    role: MessageRole::Tool {
                        tool_id: payload.tool_id.clone(),
                        name: payload.name.clone(),
                        done: payload.done.unwrap_or(false),
                        failed: false,
                    },
                    text: summary,
                });
                self.extract_cards_from_tool_start(payload, item_index);
            }
            StreamEvent::ToolProgress(payload) => {
                self.running = true;
                let item_index = self.find_tool_item_index(Some(&payload.tool_id));
                if let Some(idx) = item_index {
                    if let Some(out) = &payload.output {
                        if !out.is_empty() {
                            if payload.append.unwrap_or(true) {
                                if !self.items[idx].text.is_empty() {
                                    self.items[idx].text.push('\n');
                                }
                                self.items[idx].text.push_str(out);
                            } else {
                                self.items[idx].text = out.clone();
                            }
                        }
                    }
                }
                self.extract_cards_from_tool_progress(payload, item_index);
            }
            StreamEvent::ToolEnd(payload) => {
                let output = payload.output.clone().unwrap_or_default();
                let failed = payload.error.unwrap_or(false);
                let item_index = if let Some(idx) = self.items.iter().rposition(|item| {
                    matches!(
                        &item.role,
                        MessageRole::Tool { tool_id, done: false, .. }
                            if payload.tool_id.is_none() || *tool_id == payload.tool_id
                    )
                }) {
                    let target = &mut self.items[idx];
                    if let MessageRole::Tool {
                        done, failed: f, ..
                    } = &mut target.role
                    {
                        *done = true;
                        *f = failed;
                    }
                    if !output.is_empty() {
                        if !target.text.is_empty() {
                            target.text.push('\n');
                        }
                        target.text.push_str(&output);
                    }
                    idx
                } else {
                    let idx = self.items.len();
                    self.items.push(TranscriptItem {
                        role: MessageRole::Tool {
                            tool_id: payload.tool_id.clone(),
                            name: payload.name.clone().unwrap_or_else(|| "Tool".into()),
                            done: true,
                            failed,
                        },
                        text: output,
                    });
                    idx
                };
                self.extract_cards_from_tool_end(payload, item_index);
            }
            StreamEvent::ApprovalRequired(payload) => {
                self.running = true;
                let approval = PendingApproval {
                    action_id: payload.action_id.clone(),
                    tool_name: payload.tool.clone().unwrap_or_else(|| "Action".into()),
                    command: payload.command.clone(),
                    summary: payload
                        .description
                        .clone()
                        .or_else(|| payload.command.clone())
                        .or_else(|| payload.file.clone())
                        .unwrap_or_else(|| "Approval required".into()),
                    file: payload.file.clone(),
                    can_always_allow: payload.can_always_allow.unwrap_or(true),
                };
                self.upsert_pending_approval(approval);
                self.remote_pending_approvals = self
                    .remote_pending_approvals
                    .max(self.pending_approvals.len());
            }
            StreamEvent::ApprovalCancelled { action_id, .. } => {
                self.pending_approvals.retain(|p| p.action_id != *action_id);
                self.remote_pending_approvals = self.pending_approvals.len();
            }
            StreamEvent::Notice { text, .. } | StreamEvent::ProviderNotice { text, .. } => {
                self.items.push(TranscriptItem {
                    role: MessageRole::Notice,
                    text: text.clone(),
                });
            }
            StreamEvent::Error { message, .. } => {
                self.items.push(TranscriptItem {
                    role: MessageRole::Notice,
                    text: format!("Error: {message}"),
                });
            }
            StreamEvent::TokenUsage { total_tokens, .. } => {
                self.total_tokens = Some(*total_tokens);
            }
            StreamEvent::TurnComplete(payload) => {
                self.running = false;
                self.pending_approvals.clear();
                self.remote_pending_approvals = 0;
                if let Some(total) = payload.total_tokens {
                    self.total_tokens = Some(total);
                }
            }
            _ => {}
        }
    }

    fn find_tool_item_index(&self, target_id: Option<&str>) -> Option<usize> {
        self.items.iter().rposition(|item| {
            matches!(
                &item.role,
                MessageRole::Tool { tool_id, .. } if tool_id.as_deref() == target_id
            )
        })
    }

    fn upsert_pending_approval(&mut self, approval: PendingApproval) {
        if let Some(existing) = self
            .pending_approvals
            .iter_mut()
            .find(|p| p.action_id == approval.action_id)
        {
            *existing = approval;
        } else {
            self.pending_approvals.push(approval);
        }
    }

    fn upsert_diff_card(&mut self, card: DiffCard) {
        if let Some(existing) = self
            .diff_cards
            .iter_mut()
            .find(|d| d.file == card.file && d.tool_id == card.tool_id)
        {
            *existing = card;
        } else {
            self.diff_cards.push(card);
        }
    }

    fn upsert_preview_card(&mut self, raw_path: &str, item_index: Option<usize>) {
        let Some((path, kind)) = parse_preview_asset(raw_path) else {
            return;
        };
        let norm = normalize_path_key(&path);
        if let Some(existing) = self
            .preview_cards
            .iter_mut()
            .find(|c| normalize_path_key(&c.path) == norm)
        {
            if existing.item_index.is_none() {
                existing.item_index = item_index;
            }
            return;
        }
        let display_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::to_owned)
            .unwrap_or_else(|| path.display().to_string());
        self.preview_cards.push(PreviewCard {
            path,
            display_name,
            kind,
            thumbnail: ThumbnailState::Pending,
            item_index,
        });
    }

    fn scan_text_for_previews(&mut self, text: &str, item_index: Option<usize>) {
        for candidate in extract_asset_paths_from_text(text) {
            self.upsert_preview_card(&candidate, item_index);
        }
    }

    fn scan_locations_for_previews(
        &mut self,
        locations: Option<&[ToolLocation]>,
        item_index: Option<usize>,
    ) {
        if let Some(locs) = locations {
            for loc in locs {
                self.upsert_preview_card(&loc.path, item_index);
            }
        }
    }

    fn extract_content_blocks(
        &mut self,
        tool_id: Option<&str>,
        blocks: Option<&[ToolContentBlock]>,
        item_index: Option<usize>,
    ) {
        let Some(blocks) = blocks else {
            return;
        };
        for block in blocks {
            match block {
                ToolContentBlock::Diff {
                    path,
                    old_text,
                    new_text,
                    ..
                } => {
                    let card = build_diff_card_from_texts(
                        tool_id.map(str::to_owned),
                        path,
                        old_text.as_deref(),
                        new_text,
                        item_index,
                    );
                    self.upsert_diff_card(card);
                    self.upsert_preview_card(path, item_index);
                }
                ToolContentBlock::Content { content, .. } => {
                    if let Some(text) = &content.text {
                        self.scan_text_for_previews(text, item_index);
                    }
                    if let Some(uri) = &content.uri {
                        self.upsert_preview_card(uri.trim_start_matches("file://"), item_index);
                    }
                }
                ToolContentBlock::Terminal { .. } => {}
            }
        }
    }

    fn extract_cards_from_tool_start(&mut self, payload: &ToolStartPayload, item_index: usize) {
        if let Some(diff) = &payload.diff {
            if let Some(card) = parse_unified_diff(
                payload.tool_id.clone(),
                payload.file.as_deref().or(payload.title.as_deref()),
                diff,
                Some(item_index),
            ) {
                self.upsert_diff_card(card);
            }
        }
        self.extract_content_blocks(
            payload.tool_id.as_deref(),
            payload.content.as_deref(),
            Some(item_index),
        );
        if let Some(file) = &payload.file {
            self.upsert_preview_card(file, Some(item_index));
        }
        self.scan_locations_for_previews(payload.locations.as_deref(), Some(item_index));
        if let Some(cmd) = &payload.command {
            self.scan_text_for_previews(cmd, Some(item_index));
        }
        if let Some(out) = &payload.output {
            self.scan_text_for_previews(out, Some(item_index));
        }
    }

    fn extract_cards_from_tool_progress(
        &mut self,
        payload: &ToolProgressPayload,
        item_index: Option<usize>,
    ) {
        self.extract_content_blocks(
            Some(&payload.tool_id),
            payload.content.as_deref(),
            item_index,
        );
        self.scan_locations_for_previews(payload.locations.as_deref(), item_index);
        if let Some(out) = &payload.output {
            self.scan_text_for_previews(out, item_index);
        }
    }

    fn extract_cards_from_tool_end(&mut self, payload: &ToolEndPayload, item_index: usize) {
        if let Some(diff) = &payload.diff {
            if let Some(card) = parse_unified_diff(
                payload.tool_id.clone(),
                payload.file.as_deref().or(payload.title.as_deref()),
                diff,
                Some(item_index),
            ) {
                self.upsert_diff_card(card);
            }
        }
        self.extract_content_blocks(
            payload.tool_id.as_deref(),
            payload.content.as_deref(),
            Some(item_index),
        );
        if let Some(file) = &payload.file {
            self.upsert_preview_card(file, Some(item_index));
        }
        self.scan_locations_for_previews(payload.locations.as_deref(), Some(item_index));
        if let Some(cmd) = &payload.command {
            self.scan_text_for_previews(cmd, Some(item_index));
        }
        if let Some(out) = &payload.output {
            self.scan_text_for_previews(out, Some(item_index));
        }
    }

    /// Exports this chat as a zero-dependency, inert standalone HTML page
    /// matching Clanker Controller's `chat-share.js` `shareHtml` output.
    pub fn export_inert_html(&self) -> String {
        let mut body = String::new();
        for item in &self.items {
            let (label, class) = match &item.role {
                MessageRole::User => ("You".to_owned(), "item-user"),
                MessageRole::Assistant => ("Assistant".to_owned(), "item-assistant"),
                MessageRole::Thought => ("Thought".to_owned(), "item-thought"),
                MessageRole::Tool { name, .. } => (format!("Tool · {name}"), "item-tool"),
                MessageRole::Notice => ("Notice".to_owned(), "item-notice"),
            };
            body.push_str(&format!(
                "    <article class=\"item {class}\"><div class=\"head\">{}</div><div class=\"body\">{}</div></article>\n",
                escape_html(&label),
                escape_html(&item.text)
            ));
        }
        format!(
            "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"utf-8\" />\n  <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline';\" />\n  <title>{} — Clanker Share</title>\n  <style>body{{margin:0;padding:28px;background:#0f1014;color:#ecebe7;font:14.5px/1.6 system-ui,sans-serif}}main{{max-width:820px;margin:0 auto}}.item{{border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:13px 16px;margin:10px 0;background:#161822}}.item-user{{background:rgba(138,203,255,.12)}}.head{{font-size:12px;font-weight:600;color:#9e9d96;margin-bottom:6px}}.body{{white-space:pre-wrap;word-break:break-word}}</style>\n</head>\n<body>\n  <main>\n    <h1>{}</h1>\n{body}  </main>\n</body>\n</html>\n",
            escape_html(&self.title),
            escape_html(&self.title),
        )
    }
}

/// Cross-session attention state for the desktop sidebar/header attention ring
/// and jump-to-waiting-approval banner.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AttentionSummary {
    pub total_pending_approvals: usize,
    pub sessions_waiting: usize,
    pub active_chat_pending: usize,
    pub other_sessions_waiting: usize,
    pub next_waiting_chat_id: Option<String>,
    pub next_waiting_title: Option<String>,
}

/// Top-level desktop app state shared between the GPUI view and daemon runtime.
#[derive(Debug, Clone)]
pub struct DesktopAppState {
    pub theme: ThemeMode,
    pub default_project_root: String,
    pub daemon_connected: bool,
    pub daemon_endpoint: Option<String>,
    pub active_chat_id: String,
    pub chats: BTreeMap<String, ChatSession>,
    pub models: Vec<ModelChoice>,
    pub selected_model: String,
    pub composer_text: String,
    pub composer_cursor: usize,
    pub queued_prompts: Vec<QueuedPrompt>,
    pub routines: Vec<RoutineStatus>,
    next_queue_seq: u64,
}

impl DesktopAppState {
    pub fn initial(project_root: impl Into<String>) -> Self {
        let project_root = project_root.into();
        let chat = ChatSession::new("chat-1", "New chat", project_root.clone());
        let mut chats = BTreeMap::new();
        chats.insert(chat.id.clone(), chat);
        Self {
            theme: ThemeMode::Ink,
            default_project_root: project_root,
            daemon_connected: false,
            daemon_endpoint: None,
            active_chat_id: "chat-1".into(),
            chats,
            models: vec![
                ModelChoice {
                    id: "auto".into(),
                    label: "Auto".into(),
                    provider: "router".into(),
                },
                ModelChoice {
                    id: "claude-sonnet-5-5-high".into(),
                    label: "Claude Sonnet High".into(),
                    provider: "claude".into(),
                },
                ModelChoice {
                    id: "gpt-6.1-sol-high".into(),
                    label: "GPT 6.1 Sol High".into(),
                    provider: "codex".into(),
                },
                ModelChoice {
                    id: "gemini-4-neon-high".into(),
                    label: "Gemini 4 Neon High".into(),
                    provider: "gemini".into(),
                },
            ],
            selected_model: "auto".into(),
            composer_text: String::new(),
            composer_cursor: 0,
            queued_prompts: Vec::new(),
            routines: Vec::new(),
            next_queue_seq: 1,
        }
    }

    pub fn active_chat(&self) -> Option<&ChatSession> {
        self.chats.get(&self.active_chat_id)
    }

    pub fn active_chat_mut(&mut self) -> Option<&mut ChatSession> {
        self.chats.get_mut(&self.active_chat_id)
    }

    pub fn toggle_theme(&mut self) {
        self.theme = match self.theme {
            ThemeMode::Ink => ThemeMode::Paper,
            ThemeMode::Paper => ThemeMode::Ink,
        };
    }

    pub fn create_chat(&mut self, project_root: impl Into<String>) -> String {
        let mut index = self.chats.len() + 1;
        let mut id = format!("chat-{index}");
        while self.chats.contains_key(&id) {
            index += 1;
            id = format!("chat-{index}");
        }
        let mut chat = ChatSession::new(id.clone(), "New chat", project_root);
        chat.model_id = self.selected_model.clone();
        self.chats.insert(id.clone(), chat);
        self.active_chat_id = id.clone();
        id
    }

    pub fn set_active_chat(&mut self, chat_id: impl Into<String>) {
        let chat_id = chat_id.into();
        if !self.chats.contains_key(&chat_id) {
            let mut chat = ChatSession::new(
                chat_id.clone(),
                chat_id.clone(),
                self.default_project_root.clone(),
            );
            chat.model_id = self.selected_model.clone();
            self.chats.insert(chat_id.clone(), chat);
        }
        self.active_chat_id = chat_id;
        if let Some(chat) = self.chats.get(&self.active_chat_id) {
            self.selected_model = chat.model_id.clone();
        }
    }

    // -------------------------------------------------------------------------
    // Interactive Composer & Queueing
    // -------------------------------------------------------------------------

    /// Inserts one character at `composer_cursor` (char index) and advances cursor.
    pub fn insert_char(&mut self, ch: char) {
        let clamped = self.clamp_cursor();
        let byte_idx = char_to_byte_index(&self.composer_text, clamped);
        self.composer_text.insert(byte_idx, ch);
        self.composer_cursor = clamped + 1;
    }

    /// Inserts a multi-character string (e.g. IME or paste) at `composer_cursor`.
    pub fn insert_str(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let clamped = self.clamp_cursor();
        let byte_idx = char_to_byte_index(&self.composer_text, clamped);
        self.composer_text.insert_str(byte_idx, text);
        self.composer_cursor = clamped + text.chars().count();
    }

    /// Deletes the character immediately before `composer_cursor`.
    pub fn backspace(&mut self) {
        let clamped = self.clamp_cursor();
        if clamped == 0 {
            return;
        }
        let prev_char = clamped - 1;
        let start = char_to_byte_index(&self.composer_text, prev_char);
        let end = char_to_byte_index(&self.composer_text, clamped);
        self.composer_text.replace_range(start..end, "");
        self.composer_cursor = prev_char;
    }

    /// Inserts a newline (`\n`) at `composer_cursor`.
    pub fn insert_newline(&mut self) {
        self.insert_char('\n');
    }

    pub fn move_cursor_left(&mut self) {
        let clamped = self.clamp_cursor();
        self.composer_cursor = clamped.saturating_sub(1);
    }

    pub fn move_cursor_right(&mut self) {
        let len = self.composer_text.chars().count();
        self.composer_cursor = (self.composer_cursor + 1).min(len);
    }

    pub fn clear_composer(&mut self) {
        self.composer_text.clear();
        self.composer_cursor = 0;
    }

    /// Takes the current composer text if non-empty after trimming, clearing the
    /// draft and resetting `composer_cursor` to `0`.
    pub fn take_submit_prompt(&mut self) -> Option<String> {
        let trimmed = self.composer_text.trim().to_owned();
        if trimmed.is_empty() {
            return None;
        }
        self.composer_text.clear();
        self.composer_cursor = 0;
        Some(trimmed)
    }

    /// Enqueues a prompt for the active chat while a turn is running.
    pub fn enqueue_prompt(&mut self, text: impl Into<String>) -> QueuedPrompt {
        let id = format!("q-{}", self.next_queue_seq);
        self.next_queue_seq += 1;
        let queued = QueuedPrompt {
            id,
            chat_id: self.active_chat_id.clone(),
            text: text.into(),
            model_id: self.selected_model.clone(),
        };
        self.queued_prompts.push(queued.clone());
        queued
    }

    /// Pops the oldest queued prompt waiting for `chat_id` (FIFO).
    pub fn pop_next_queued_prompt(&mut self, chat_id: &str) -> Option<QueuedPrompt> {
        let idx = self
            .queued_prompts
            .iter()
            .position(|q| q.chat_id == chat_id)?;
        Some(self.queued_prompts.remove(idx))
    }

    pub fn queued_count_for(&self, chat_id: &str) -> usize {
        self.queued_prompts
            .iter()
            .filter(|q| q.chat_id == chat_id)
            .count()
    }

    /// Takes the current composer prompt and either returns `SendNow` (when idle)
    /// or enqueues it and returns `Queued` (when the active chat is busy).
    pub fn submit_composer(&mut self) -> Option<ComposerSubmission> {
        let prompt = self.take_submit_prompt()?;
        if self.is_busy() {
            let queued = self.enqueue_prompt(prompt);
            Some(ComposerSubmission::Queued(queued))
        } else {
            let chat_id = self.active_chat_id.clone();
            let model_id = self.selected_model.clone();
            if let Some(chat) = self.chats.get_mut(&chat_id) {
                chat.model_id = model_id.clone();
                chat.push_user_prompt(prompt.clone());
            }
            Some(ComposerSubmission::SendNow {
                chat_id,
                text: prompt,
                model_id,
            })
        }
    }

    pub fn selected_model_choice(&self) -> Option<&ModelChoice> {
        self.models.iter().find(|m| m.id == self.selected_model)
    }

    /// Cycles `selected_model` to the next entry in `self.models` and syncs the
    /// active chat's `model_id`.
    pub fn cycle_model(&mut self) -> &str {
        if !self.models.is_empty() {
            let current_idx = self
                .models
                .iter()
                .position(|m| m.id == self.selected_model)
                .unwrap_or(0);
            let next_idx = (current_idx + 1) % self.models.len();
            self.selected_model = self.models[next_idx].id.clone();
            if let Some(chat) = self.chats.get_mut(&self.active_chat_id) {
                chat.model_id = self.selected_model.clone();
            }
        }
        &self.selected_model
    }

    pub fn select_model(&mut self, model_id: impl Into<String>) {
        self.selected_model = model_id.into();
        if let Some(chat) = self.chats.get_mut(&self.active_chat_id) {
            chat.model_id = self.selected_model.clone();
        }
    }

    /// Returns `true` while the active chat has an in-flight turn.
    pub fn is_busy(&self) -> bool {
        self.active_chat().is_some_and(|chat| chat.running)
    }

    /// Computes cross-session attention-ring metrics and the next waiting chat
    /// to jump to when any session has pending approvals.
    pub fn attention_summary(&self) -> AttentionSummary {
        let mut total_pending_approvals = 0usize;
        let mut waiting_ids: Vec<&str> = Vec::new();
        for (id, chat) in &self.chats {
            let count = chat.pending_approval_count();
            if count > 0 {
                total_pending_approvals += count;
                waiting_ids.push(id.as_str());
            }
        }
        let sessions_waiting = waiting_ids.len();
        let active_chat_pending = self
            .active_chat()
            .map_or(0, ChatSession::pending_approval_count);
        let other_waiting: Vec<&str> = waiting_ids
            .iter()
            .copied()
            .filter(|id| *id != self.active_chat_id.as_str())
            .collect();
        let other_sessions_waiting = other_waiting.len();

        let next_waiting_chat_id = if !other_waiting.is_empty() {
            other_waiting
                .iter()
                .copied()
                .find(|id| *id > self.active_chat_id.as_str())
                .or_else(|| other_waiting.first().copied())
                .map(str::to_owned)
        } else if active_chat_pending > 0 {
            Some(self.active_chat_id.clone())
        } else {
            None
        };

        let next_waiting_title = next_waiting_chat_id
            .as_deref()
            .and_then(|id| self.chats.get(id))
            .map(|c| c.title.clone());

        AttentionSummary {
            total_pending_approvals,
            sessions_waiting,
            active_chat_pending,
            other_sessions_waiting,
            next_waiting_chat_id,
            next_waiting_title,
        }
    }

    /// Switches `active_chat_id` to the next session awaiting approval, if any.
    pub fn jump_to_next_waiting_approval(&mut self) -> Option<String> {
        let target = self.attention_summary().next_waiting_chat_id?;
        self.set_active_chat(&target);
        Some(target)
    }

    fn clamp_cursor(&self) -> usize {
        self.composer_cursor.min(self.composer_text.chars().count())
    }

    // -------------------------------------------------------------------------
    // Shared Session Sync, Replay & Stream Reduction
    // -------------------------------------------------------------------------

    /// Merges a `clankerd/list_sessions` snapshot into local `chats` without
    /// discarding local transcript history.
    pub fn apply_session_list(&mut self, sessions: Vec<SessionSummary>) {
        let mut seen = HashSet::with_capacity(sessions.len());
        for summary in sessions {
            seen.insert(summary.chat_id.clone());
            let chat = self
                .chats
                .entry(summary.chat_id.clone())
                .or_insert_with(|| {
                    ChatSession::new(
                        summary.chat_id.clone(),
                        summary.chat_id.clone(),
                        self.default_project_root.clone(),
                    )
                });
            chat.running = summary.active;
            chat.active_turn_id = summary.turn_id;
            if let Some(agent) = summary.agent {
                chat.agent = Some(agent);
            }
            if let Some(model) = summary.model {
                chat.model_id = model;
            }
            chat.subscribers = summary.subscribers;
            chat.buffered_events = summary.buffered_events;
            chat.remote_pending_approvals = summary.pending_approvals;
            chat.remote_session = true;
        }

        for (id, chat) in &mut self.chats {
            if chat.remote_session && !seen.contains(id) {
                chat.running = false;
                chat.subscribers = 0;
                chat.buffered_events = 0;
                chat.remote_pending_approvals = 0;
            }
        }
    }

    /// Idempotently loads an `AttachSessionResult` (replayed envelopes + active
    /// `pending_approvals`) into the matching chat without duplicating items or
    /// cards across reconnects.
    pub fn apply_attach_result(&mut self, result: AttachSessionResult) {
        let chat_id = result.chat_id.clone();
        let incoming_key = result
            .turn_id
            .clone()
            .filter(|t| !t.trim().is_empty())
            .or_else(|| first_replay_fingerprint(&result.replayed));

        {
            let chat = self.chats.entry(chat_id.clone()).or_insert_with(|| {
                ChatSession::new(
                    chat_id.clone(),
                    chat_id.clone(),
                    self.default_project_root.clone(),
                )
            });

            if incoming_key.is_some() && chat.applied_turn_key == incoming_key {
                // Same turn replayed on reconnect: roll back to the turn boundary
                // before re-applying so items, diffs, and preview cards stay
                // strictly deduplicated.
                chat.items.truncate(chat.turn_base_items);
                chat.diff_cards.truncate(chat.turn_base_diffs);
                chat.preview_cards.truncate(chat.turn_base_previews);
                chat.pending_approvals.clear();
            } else if chat.applied_turn_key.is_none() && chat.items.len() == chat.turn_base_items {
                // Fresh chat or immediately after local push_user_prompt.
                chat.applied_turn_key = incoming_key.clone();
                chat.pending_approvals.clear();
            } else if !result.replayed.is_empty() || !result.pending_approvals.is_empty() {
                // New remote turn started since our last attach: preserve prior
                // turns and establish a new turn boundary here.
                chat.turn_base_items = chat.items.len();
                chat.turn_base_diffs = chat.diff_cards.len();
                chat.turn_base_previews = chat.preview_cards.len();
                chat.applied_turn_key = incoming_key.clone();
                chat.pending_approvals.clear();
            }

            chat.remote_session = true;
            chat.active_turn_id = result.turn_id.clone();
            if let Some(agent) = &result.agent {
                chat.agent = Some(agent.clone());
            }
            if let Some(model) = &result.model {
                chat.model_id = model.clone();
            }
        }

        for env in &result.replayed {
            if let Envelope::Event { turn_id, event, .. } = env {
                self.apply_stream_event_with_turn(&chat_id, turn_id.as_deref(), event);
            }
        }

        for env in &result.pending_approvals {
            if let Envelope::Event {
                event: StreamEvent::ApprovalRequired(payload),
                ..
            } = env
            {
                if let Some(chat) = self.chats.get_mut(&chat_id) {
                    chat.upsert_pending_approval(PendingApproval {
                        action_id: payload.action_id.clone(),
                        tool_name: payload.tool.clone().unwrap_or_else(|| "Action".into()),
                        command: payload.command.clone(),
                        summary: payload
                            .description
                            .clone()
                            .or_else(|| payload.command.clone())
                            .or_else(|| payload.file.clone())
                            .unwrap_or_else(|| "Approval required".into()),
                        file: payload.file.clone(),
                        can_always_allow: payload.can_always_allow.unwrap_or(true),
                    });
                }
            }
        }

        if let Some(chat) = self.chats.get_mut(&chat_id) {
            chat.running = result.active;
            chat.remote_pending_approvals = chat.pending_approvals.len();
            if chat.applied_turn_key.is_none() {
                chat.applied_turn_key = incoming_key;
            }
            if chat.subscribers == 0 {
                chat.subscribers = 1;
            }
        }
    }

    /// Applies a single `clanker_protocol::Envelope` from `clankerd`.
    /// Returns `Some(next_queued)` if a `TurnComplete` freed a chat that has a
    /// queued prompt waiting to run.
    pub fn apply_envelope(&mut self, envelope: &Envelope) -> Option<QueuedPrompt> {
        if let Envelope::Event {
            chat_id,
            turn_id,
            event,
            ..
        } = envelope
        {
            return self.apply_stream_event_with_turn(chat_id, turn_id.as_deref(), event);
        }
        None
    }

    /// Applies one `StreamEvent` into `chat_id` (creating the chat if needed)
    /// and updates global routine status lanes. Returns the next `QueuedPrompt`
    /// for `chat_id` when a `TurnComplete` arrives.
    pub fn apply_stream_event(
        &mut self,
        chat_id: &str,
        event: &StreamEvent,
    ) -> Option<QueuedPrompt> {
        self.apply_stream_event_with_turn(chat_id, None, event)
    }

    pub fn apply_stream_event_with_turn(
        &mut self,
        chat_id: &str,
        turn_id: Option<&str>,
        event: &StreamEvent,
    ) -> Option<QueuedPrompt> {
        self.update_routines_from_event(event);

        if let Some(chat) = self.chats.get_mut(chat_id) {
            chat.apply_event_with_turn(turn_id, event);
        } else {
            let mut chat = ChatSession::new(
                chat_id.to_owned(),
                chat_id.to_owned(),
                self.default_project_root.clone(),
            );
            chat.remote_session = true;
            chat.apply_event_with_turn(turn_id, event);
            self.chats.insert(chat_id.to_owned(), chat);
        }

        if matches!(event, StreamEvent::TurnComplete(_)) {
            return self.pop_next_queued_prompt(chat_id);
        }
        None
    }

    /// Clears a pending approval locally on `chat_id` (or active chat if `None`).
    pub fn settle_approval_locally(&mut self, chat_id: Option<&str>, action_id: &str) -> bool {
        let target = chat_id.unwrap_or(&self.active_chat_id).to_owned();
        self.chats
            .get_mut(&target)
            .is_some_and(|chat| chat.settle_approval_locally(action_id))
    }

    /// Refreshes thumbnail status for every 3D/CAD preview card on the active chat.
    pub fn refresh_active_previews(&mut self, surface: &dyn PreviewSurface) {
        if let Some(chat) = self.active_chat_mut() {
            chat.refresh_preview_thumbnails(surface);
        }
    }

    /// Opens the interactive 3D/CAD inspector for `asset_path` via `PreviewSurface`.
    pub fn open_preview_inspector(
        &self,
        surface: &dyn PreviewSurface,
        asset_path: &Path,
    ) -> Result<(), PreviewError> {
        if let Some(chat) = self.active_chat() {
            chat.open_preview_inspector(surface, asset_path)
        } else {
            let resolved = resolve_asset_path(Path::new(&self.default_project_root), asset_path);
            surface.open_inspector(&resolved)
        }
    }

    fn update_routines_from_event(&mut self, event: &StreamEvent) {
        match event {
            StreamEvent::SubagentStart {
                id,
                description,
                subagent_type,
                prompt,
                extra,
                ..
            } => {
                let title = description
                    .clone()
                    .or_else(|| extra_str(extra, "title"))
                    .or_else(|| subagent_type.clone())
                    .or_else(|| prompt.as_ref().map(|p| truncate_label(p, 44)))
                    .unwrap_or_else(|| id.clone());
                let completed = extra_usize(extra, "completedSteps").unwrap_or(0);
                let total = extra_usize(extra, "totalSteps")
                    .or_else(|| extra_usize(extra, "steps"))
                    .unwrap_or(0);
                let worktree = extra_str(extra, "worktree").or_else(|| extra_str(extra, "branch"));
                self.upsert_routine(RoutineStatus {
                    lane_id: id.clone(),
                    title,
                    state: RoutineState::Running,
                    completed_steps: completed,
                    total_steps: total,
                    summary: None,
                    worktree,
                });
            }
            StreamEvent::SubagentEvent { id, event, .. } => {
                let lane = self.ensure_routine_mut(id);
                if let Some(ev_type) = event.get("type").and_then(Value::as_str) {
                    match ev_type {
                        "plan" => {
                            if let Some(entries) = event.get("entries").and_then(Value::as_array) {
                                let total = entries.len();
                                let completed = entries
                                    .iter()
                                    .filter(|e| {
                                        e.get("status").and_then(Value::as_str) == Some("completed")
                                    })
                                    .count();
                                lane.total_steps = total;
                                lane.completed_steps = completed;
                                if total > 0 && completed == total {
                                    lane.state = RoutineState::Completed;
                                } else {
                                    lane.state = RoutineState::Running;
                                }
                            }
                        }
                        "tool_end" => {
                            lane.completed_steps += 1;
                            if lane.total_steps < lane.completed_steps {
                                lane.total_steps = lane.completed_steps;
                            }
                        }
                        "turn_complete" => {
                            lane.state = RoutineState::Completed;
                            if lane.total_steps > 0 {
                                lane.completed_steps = lane.total_steps;
                            }
                        }
                        _ => {}
                    }
                }
                if let Some(c) = event.get("completedSteps").and_then(Value::as_u64) {
                    lane.completed_steps = c as usize;
                }
                if let Some(t) = event.get("totalSteps").and_then(Value::as_u64) {
                    lane.total_steps = t as usize;
                }
                if let Some(s) = event
                    .get("state")
                    .or_else(|| event.get("status"))
                    .and_then(Value::as_str)
                {
                    lane.state = parse_routine_state(s);
                }
                if let Some(title) = event.get("title").and_then(Value::as_str) {
                    lane.title = title.to_owned();
                }
            }
            StreamEvent::SubagentStatus {
                id,
                status,
                summary,
                extra,
                ..
            } => {
                let lane = self.ensure_routine_mut(id);
                if let Some(title) = extra_str(extra, "title") {
                    lane.title = title;
                }
                if let Some(wt) =
                    extra_str(extra, "worktree").or_else(|| extra_str(extra, "branch"))
                {
                    lane.worktree = Some(wt);
                }
                if let Some(c) = extra_usize(extra, "completedSteps") {
                    lane.completed_steps = c;
                }
                if let Some(t) = extra_usize(extra, "totalSteps") {
                    lane.total_steps = t;
                }
                lane.state = parse_routine_state(status);
                if lane.state == RoutineState::Completed && lane.total_steps > 0 {
                    lane.completed_steps = lane.total_steps;
                }
                if summary.is_some() {
                    lane.summary = summary.clone();
                }
            }
            StreamEvent::SubagentEnd {
                id, output, error, ..
            } => {
                let lane = self.ensure_routine_mut(id);
                lane.state = if error.unwrap_or(false) {
                    RoutineState::Failed
                } else {
                    RoutineState::Completed
                };
                if lane.total_steps > 0 && lane.state == RoutineState::Completed {
                    lane.completed_steps = lane.total_steps;
                } else if lane.total_steps == 0 {
                    lane.total_steps = 1;
                    lane.completed_steps = usize::from(lane.state == RoutineState::Completed);
                }
                if let Some(out) = output {
                    lane.summary = Some(truncate_label(out, 72));
                }
            }
            StreamEvent::Plan { entries, extra, .. } => {
                let lane_id = extra_str(extra, "laneId")
                    .or_else(|| extra_str(extra, "routineId"))
                    .unwrap_or_else(|| format!("plan:{}", self.active_chat_id));
                let title = extra_str(extra, "title").unwrap_or_else(|| "Active Plan".into());
                let total = entries.len();
                let completed = entries
                    .iter()
                    .filter(|e| e.status == PlanStatus::Completed)
                    .count();
                let in_progress = entries.iter().any(|e| e.status == PlanStatus::InProgress);
                let state = if total > 0 && completed == total {
                    RoutineState::Completed
                } else if in_progress || completed > 0 {
                    RoutineState::Running
                } else {
                    RoutineState::Pending
                };
                let worktree = extra_str(extra, "worktree");
                self.upsert_routine(RoutineStatus {
                    lane_id,
                    title,
                    state,
                    completed_steps: completed,
                    total_steps: total,
                    summary: entries
                        .iter()
                        .find(|e| e.status == PlanStatus::InProgress)
                        .map(|e| e.content.clone()),
                    worktree,
                });
            }
            StreamEvent::Notice {
                text, kind, extra, ..
            } if kind.as_deref().is_some_and(|k| k.starts_with("routine")) => {
                let lane_id = extra_str(extra, "laneId")
                    .or_else(|| extra_str(extra, "id"))
                    .unwrap_or_else(|| "routine".into());
                let title = extra_str(extra, "title").unwrap_or_else(|| truncate_label(text, 44));
                let state = extra_str(extra, "state")
                    .or_else(|| extra_str(extra, "status"))
                    .map(|s| parse_routine_state(&s))
                    .unwrap_or(RoutineState::Running);
                let completed = extra_usize(extra, "completedSteps").unwrap_or(0);
                let total = extra_usize(extra, "totalSteps").unwrap_or(0);
                let worktree = extra_str(extra, "worktree").or_else(|| extra_str(extra, "branch"));
                self.upsert_routine(RoutineStatus {
                    lane_id,
                    title,
                    state,
                    completed_steps: completed,
                    total_steps: total,
                    summary: Some(truncate_label(text, 72)),
                    worktree,
                });
            }
            _ => {}
        }
    }

    fn upsert_routine(&mut self, routine: RoutineStatus) {
        if let Some(existing) = self
            .routines
            .iter_mut()
            .find(|r| r.lane_id == routine.lane_id)
        {
            *existing = routine;
        } else {
            self.routines.push(routine);
        }
    }

    fn ensure_routine_mut(&mut self, lane_id: &str) -> &mut RoutineStatus {
        if let Some(idx) = self.routines.iter().position(|r| r.lane_id == lane_id) {
            return &mut self.routines[idx];
        }
        self.routines.push(RoutineStatus {
            lane_id: lane_id.to_owned(),
            title: lane_id.to_owned(),
            state: RoutineState::Running,
            completed_steps: 0,
            total_steps: 0,
            summary: None,
            worktree: None,
        });
        let idx = self.routines.len() - 1;
        &mut self.routines[idx]
    }
}

// -----------------------------------------------------------------------------
// Helper Functions
// -----------------------------------------------------------------------------

fn char_to_byte_index(text: &str, char_idx: usize) -> usize {
    text.char_indices()
        .nth(char_idx)
        .map_or(text.len(), |(byte_idx, _)| byte_idx)
}

fn resolve_asset_path(project_root: &Path, asset_path: &Path) -> PathBuf {
    if asset_path.is_absolute() {
        asset_path.to_path_buf()
    } else {
        project_root.join(asset_path)
    }
}

fn normalize_path_key(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/").to_lowercase()
}

fn is_inline_preview_extension(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "stl"
            | "step"
            | "stp"
            | "glb"
            | "gltf"
            | "blend"
            | "3mf"
            | "obj"
            | "dxf"
            | "igs"
            | "iges"
            | "ply"
    )
}

fn parse_preview_asset(raw: &str) -> Option<(PathBuf, PreviewKind)> {
    let cleaned = raw
        .trim()
        .trim_matches(['`', '"', '\'', '(', ')', '[', ']', '<', '>'])
        .trim_end_matches([',', ';', ':', '.', '!', '?']);
    if cleaned.is_empty() || cleaned.contains('\n') || cleaned.contains('\r') {
        return None;
    }
    let path = PathBuf::from(cleaned);
    if !is_inline_preview_extension(&path) {
        return None;
    }
    let kind = classify_asset(&path)?;
    Some((path, kind))
}

fn extract_asset_paths_from_text(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    for token in text.split_whitespace() {
        if let Some((path, _)) = parse_preview_asset(token) {
            found.push(path.to_string_lossy().into_owned());
        }
    }
    found
}

fn parse_unified_diff(
    tool_id: Option<String>,
    fallback_file: Option<&str>,
    diff: &str,
    item_index: Option<usize>,
) -> Option<DiffCard> {
    let mut added = 0usize;
    let mut removed = 0usize;
    let mut detected_file: Option<String> = None;
    let mut preview_lines = Vec::new();

    for line in diff.lines() {
        if let Some(rest) = line.strip_prefix("+++ ") {
            let trimmed = rest.trim();
            if trimmed != "/dev/null" {
                detected_file = Some(trimmed.strip_prefix("b/").unwrap_or(trimmed).to_owned());
            }
            continue;
        }
        if line.starts_with("--- ") || line.starts_with("diff --git") || line.starts_with("index ")
        {
            continue;
        }
        if line.starts_with('+') {
            added += 1;
        } else if line.starts_with('-') {
            removed += 1;
        }
        if preview_lines.len() < MAX_DIFF_PREVIEW_LINES {
            preview_lines.push(line.to_owned());
        }
    }

    if added == 0 && removed == 0 && preview_lines.is_empty() {
        return None;
    }

    let file = fallback_file
        .filter(|f| !f.trim().is_empty())
        .map(str::to_owned)
        .or(detected_file)
        .unwrap_or_else(|| "modified file".into());

    Some(DiffCard {
        tool_id,
        file,
        added,
        removed,
        preview_lines,
        item_index,
    })
}

fn build_diff_card_from_texts(
    tool_id: Option<String>,
    path: &str,
    old_text: Option<&str>,
    new_text: &str,
    item_index: Option<usize>,
) -> DiffCard {
    let old_lines: Vec<&str> = old_text.unwrap_or_default().lines().collect();
    let new_lines: Vec<&str> = new_text.lines().collect();

    let mut prefix = 0usize;
    while prefix < old_lines.len()
        && prefix < new_lines.len()
        && old_lines[prefix] == new_lines[prefix]
    {
        prefix += 1;
    }

    let mut old_end = old_lines.len();
    let mut new_end = new_lines.len();
    while old_end > prefix && new_end > prefix && old_lines[old_end - 1] == new_lines[new_end - 1] {
        old_end -= 1;
        new_end -= 1;
    }

    let removed_slice = &old_lines[prefix..old_end];
    let added_slice = &new_lines[prefix..new_end];
    let mut preview_lines = Vec::new();
    for line in removed_slice {
        if preview_lines.len() >= MAX_DIFF_PREVIEW_LINES {
            break;
        }
        preview_lines.push(format!("-{line}"));
    }
    for line in added_slice {
        if preview_lines.len() >= MAX_DIFF_PREVIEW_LINES {
            break;
        }
        preview_lines.push(format!("+{line}"));
    }

    DiffCard {
        tool_id,
        file: path.to_owned(),
        added: added_slice.len(),
        removed: removed_slice.len(),
        preview_lines,
        item_index,
    }
}

fn first_replay_fingerprint(replayed: &[Envelope]) -> Option<String> {
    replayed.iter().find_map(|env| match env {
        Envelope::Event { event, .. } => event_fingerprint(event),
        _ => None,
    })
}

fn event_fingerprint(event: &StreamEvent) -> Option<String> {
    serde_json::to_string(event).ok().map(|json| {
        let mut hash: u64 = 0xcbf29ce484222325;
        for byte in json.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x100000001b3);
        }
        format!("fp:{hash:016x}")
    })
}

fn parse_routine_state(raw: &str) -> RoutineState {
    match raw.trim().to_ascii_lowercase().as_str() {
        "completed" | "done" | "ok" | "success" | "succeeded" | "finished" => {
            RoutineState::Completed
        }
        "failed" | "error" | "errored" | "cancelled" | "canceled" | "aborted" => {
            RoutineState::Failed
        }
        "pending" | "queued" | "waiting" | "idle" => RoutineState::Pending,
        _ => RoutineState::Running,
    }
}

fn extra_str(extra: &BTreeMap<String, Value>, key: &str) -> Option<String> {
    extra
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn extra_usize(extra: &BTreeMap<String, Value>, key: &str) -> Option<usize> {
    extra.get(key).and_then(Value::as_u64).map(|v| v as usize)
}

fn truncate_label(text: &str, max_chars: usize) -> String {
    let single_line: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = single_line.chars().take(max_chars).collect();
    if single_line.chars().count() > max_chars {
        out.push('…');
    }
    out
}

fn escape_html(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::preview::{AssetMetadata, HybridPreviewSurface};
    use serde_json::json;
    use std::sync::Mutex;

    fn ev(value: serde_json::Value) -> StreamEvent {
        serde_json::from_value(value).expect("valid StreamEvent JSON")
    }

    struct MockPreviewSurface {
        cached_path: PathBuf,
        opened: Mutex<Vec<PathBuf>>,
    }

    impl PreviewSurface for MockPreviewSurface {
        fn thumbnail(&self, asset_path: &Path) -> Result<ThumbnailState, PreviewError> {
            let _ = classify_asset(asset_path)
                .ok_or_else(|| PreviewError::UnsupportedFormat(asset_path.display().to_string()))?;
            Ok(ThumbnailState::Cached(self.cached_path.clone()))
        }

        fn render_thumbnail(
            &self,
            _asset_path: &Path,
            _view: &str,
            _mode: &str,
        ) -> Result<PathBuf, PreviewError> {
            Ok(self.cached_path.clone())
        }

        fn inspect_metadata(&self, asset_path: &Path) -> Result<AssetMetadata, PreviewError> {
            Ok(AssetMetadata {
                path: asset_path.to_path_buf(),
                kind: PreviewKind::Cad3d,
                triangles: Some(1024),
                parts: Some(1),
                watertight: Some(true),
                bounds_mm: Some([40.0, 20.0, 10.0]),
            })
        }

        fn open_inspector(&self, asset_path: &Path) -> Result<(), PreviewError> {
            self.opened.lock().unwrap().push(asset_path.to_path_buf());
            Ok(())
        }
    }

    #[test]
    fn reduces_streaming_turn_with_tools_and_approval_cleanly() {
        let mut app = DesktopAppState::initial("/workspace/demo");
        app.active_chat_mut()
            .unwrap()
            .push_user_prompt("Check the build and inspect bracket.step");

        app.apply_stream_event(
            "chat-1",
            &ev(json!({ "type": "delta", "text": "Running ", "agent": "claude" })),
        );
        app.apply_stream_event(
            "chat-1",
            &ev(json!({ "type": "delta", "text": "cargo test...", "agent": "claude" })),
        );
        app.apply_stream_event(
            "chat-1",
            &ev(json!({ "type": "tool_start", "toolId": "t1", "name": "Shell", "title": "cargo test" })),
        );
        app.apply_stream_event(
            "chat-1",
            &ev(json!({ "type": "approval_required", "actionId": "act-1", "tool": "Shell", "toolId": "t1", "command": "cargo test", "description": "Run cargo test" })),
        );
        assert_eq!(app.active_chat().unwrap().pending_approvals.len(), 1);
        assert_eq!(
            app.active_chat().unwrap().pending_approvals[0].action_id,
            "act-1"
        );
        assert_eq!(
            app.active_chat().unwrap().pending_approvals[0].tool_name,
            "Shell"
        );
        assert_eq!(
            app.active_chat().unwrap().pending_approvals[0]
                .command
                .as_deref(),
            Some("cargo test")
        );

        app.apply_stream_event(
            "chat-1",
            &ev(json!({ "type": "tool_end", "toolId": "t1", "name": "Shell", "output": "test result: ok", "error": false })),
        );
        app.apply_stream_event(
            "chat-1",
            &ev(json!({ "type": "turn_complete", "agent": "claude", "totalTokens": 4200 })),
        );

        let chat = app.active_chat().unwrap();
        assert!(!chat.running);
        assert!(chat.pending_approvals.is_empty());
        assert_eq!(chat.total_tokens, Some(4200));
        assert_eq!(chat.items.len(), 3);
        assert_eq!(chat.items[1].text, "Running cargo test...");
        assert!(chat.items[2].text.contains("test result: ok"));
        assert_eq!(chat.preview_cards.len(), 1);
        assert_eq!(chat.preview_cards[0].display_name, "bracket.step");
    }

    #[test]
    fn composer_editing_model_cycling_and_busy_queueing() {
        let mut app = DesktopAppState::initial("/workspace/demo");
        assert!(!app.is_busy());
        assert_eq!(app.selected_model, "auto");

        // Unicode-safe insert, backspace, newline, cursor navigation.
        for ch in "Hello 🌍".chars() {
            app.insert_char(ch);
        }
        assert_eq!(app.composer_text, "Hello 🌍");
        assert_eq!(app.composer_cursor, 7);

        app.backspace();
        app.insert_char('!');
        app.insert_newline();
        app.insert_str("Ship it");
        assert_eq!(app.composer_text, "Hello !\nShip it");

        // Model cycling updates both app and active chat.
        assert_eq!(app.cycle_model(), "claude-sonnet-5-5-high");
        assert_eq!(
            app.active_chat().unwrap().model_id,
            "claude-sonnet-5-5-high"
        );

        // Submit while idle sends immediately and marks chat busy.
        let sub1 = app.submit_composer().expect("first submission");
        assert!(matches!(
            sub1,
            ComposerSubmission::SendNow { ref text, ref model_id, .. }
            if text == "Hello !\nShip it" && model_id == "claude-sonnet-5-5-high"
        ));
        assert!(app.is_busy());
        assert!(app.composer_text.is_empty());
        assert_eq!(app.composer_cursor, 0);

        // Empty/whitespace submit returns None.
        app.insert_str("   \n ");
        assert_eq!(app.take_submit_prompt(), None);
        app.clear_composer();

        // Typing and submitting while busy enqueues prompt instead of clobbering turn.
        app.insert_str("Second queued turn");
        let sub2 = app.submit_composer().expect("second submission");
        assert!(matches!(sub2, ComposerSubmission::Queued(_)));
        assert_eq!(app.queued_prompts.len(), 1);
        assert_eq!(app.queued_count_for("chat-1"), 1);

        // Turn completion pops the queued prompt for dispatch.
        let popped = app
            .apply_stream_event("chat-1", &ev(json!({ "type": "turn_complete" })))
            .expect("queued prompt should pop on turn_complete");
        assert_eq!(popped.text, "Second queued turn");
        assert!(app.queued_prompts.is_empty());
        assert!(!app.is_busy());
    }

    #[test]
    fn idempotent_attach_replay_deduplicates_on_reconnect() {
        let mut app = DesktopAppState::initial("/workspace/demo");

        app.apply_session_list(vec![SessionSummary {
            chat_id: "shared-1".into(),
            active: true,
            turn_id: Some("turn-7".into()),
            agent: Some("claude".into()),
            model: Some("claude-sonnet-5-5-high".into()),
            active_queue_id: None,
            subscribers: 2,
            buffered_events: 2,
            pending_approvals: 1,
        }]);
        assert!(app.chats.contains_key("shared-1"));
        assert_eq!(app.chats["shared-1"].subscribers, 2);

        let delta_env = Envelope::event(
            "shared-1",
            Some("turn-7".into()),
            ev(json!({ "type": "delta", "text": "Part 1 ", "agent": "claude" })),
        );
        let approval_env = Envelope::event(
            "shared-1",
            Some("turn-7".into()),
            ev(json!({
                "type": "approval_required",
                "actionId": "req-7",
                "tool": "Bash",
                "command": "cargo check"
            })),
        );
        let attach1 = AttachSessionResult {
            chat_id: "shared-1".into(),
            active: true,
            turn_id: Some("turn-7".into()),
            agent: Some("claude".into()),
            model: Some("claude-sonnet-5-5-high".into()),
            active_queue_id: None,
            replayed: vec![delta_env.clone(), approval_env.clone()],
            pending_approvals: vec![approval_env.clone()],
            dropped_count: 0,
            snapshot: None,
        };

        app.apply_attach_result(attach1.clone());
        assert_eq!(app.chats["shared-1"].items.len(), 1);
        assert_eq!(app.chats["shared-1"].items[0].text, "Part 1 ");
        assert_eq!(app.chats["shared-1"].pending_approvals.len(), 1);

        // Reconnect with the exact same snapshot: zero duplication!
        app.apply_attach_result(attach1);
        assert_eq!(app.chats["shared-1"].items.len(), 1);
        assert_eq!(app.chats["shared-1"].items[0].text, "Part 1 ");
        assert_eq!(app.chats["shared-1"].pending_approvals.len(), 1);

        // Reconnect with an extended snapshot including settlement + part 2:
        let settled_env = Envelope::event(
            "shared-1",
            Some("turn-7".into()),
            ev(json!({
                "type": "approval_cancelled",
                "actionId": "req-7",
                "settled": true,
                "approved": true
            })),
        );
        let delta2_env = Envelope::event(
            "shared-1",
            Some("turn-7".into()),
            ev(json!({ "type": "delta", "text": "Part 2", "agent": "claude" })),
        );
        let attach2 = AttachSessionResult {
            chat_id: "shared-1".into(),
            active: true,
            turn_id: Some("turn-7".into()),
            agent: Some("claude".into()),
            model: Some("claude-sonnet-5-5-high".into()),
            active_queue_id: None,
            replayed: vec![delta_env, approval_env, settled_env, delta2_env],
            pending_approvals: vec![],
            dropped_count: 0,
            snapshot: None,
        };

        app.apply_attach_result(attach2);
        let chat = &app.chats["shared-1"];
        assert_eq!(chat.items.len(), 1);
        assert_eq!(chat.items[0].text, "Part 1 Part 2");
        assert!(chat.pending_approvals.is_empty());
    }

    #[test]
    fn extracts_inline_diff_and_3d_preview_cards_with_preview_surface() {
        let mut app = DesktopAppState::initial("/workspace/cad");

        app.apply_stream_event(
            "chat-1",
            &ev(json!({
                "type": "tool_start",
                "toolId": "edit-1",
                "name": "Edit",
                "file": "src/main.rs",
                "diff": "--- a/src/main.rs\n+++ b/src/main.rs\n@@ -1,2 +1,3 @@\n-fn old() {}\n+fn new_a() {}\n+fn new_b() {}"
            })),
        );
        app.apply_stream_event(
            "chat-1",
            &ev(json!({
                "type": "tool_end",
                "toolId": "cad-1",
                "name": "Export",
                "file": "models/gearbox.glb",
                "output": "Exported models/gearbox.glb and drawings/plate.dxf",
                "content": [
                    {
                        "type": "diff",
                        "path": "Cargo.toml",
                        "oldText": "version = \"0.1.0\"\n",
                        "newText": "version = \"0.2.0\"\nedition = \"2021\"\n"
                    }
                ]
            })),
        );

        let chat = app.active_chat().unwrap();
        assert_eq!(chat.diff_cards.len(), 2);
        assert_eq!(chat.diff_cards[0].file, "src/main.rs");
        assert_eq!(chat.diff_cards[0].added, 2);
        assert_eq!(chat.diff_cards[0].removed, 1);
        assert_eq!(chat.diff_cards[1].file, "Cargo.toml");
        assert_eq!(chat.diff_cards[1].added, 2);
        assert_eq!(chat.diff_cards[1].removed, 1);

        assert_eq!(chat.preview_cards.len(), 2);
        assert_eq!(chat.preview_cards[0].display_name, "gearbox.glb");
        assert_eq!(chat.preview_cards[0].kind, PreviewKind::Cad3d);
        assert_eq!(chat.preview_cards[1].display_name, "plate.dxf");
        assert_eq!(chat.preview_cards[1].kind, PreviewKind::Cad2d);

        let mock = MockPreviewSurface {
            cached_path: PathBuf::from("/tmp/cached-thumb.png"),
            opened: Mutex::new(Vec::new()),
        };
        app.refresh_active_previews(&mock);
        assert_eq!(
            app.active_chat().unwrap().preview_cards[0].thumbnail,
            ThumbnailState::Cached(PathBuf::from("/tmp/cached-thumb.png"))
        );

        app.open_preview_inspector(&mock, Path::new("models/gearbox.glb"))
            .unwrap();
        assert_eq!(
            mock.opened.lock().unwrap().as_slice(),
            &[PathBuf::from("/workspace/cad/models/gearbox.glb")]
        );

        // Also verify HybridPreviewSurface resolves Pending cleanly.
        let hybrid = HybridPreviewSurface::new(std::env::temp_dir(), None);
        app.refresh_active_previews(&hybrid);
        assert_eq!(
            app.active_chat().unwrap().preview_cards[0].thumbnail,
            ThumbnailState::Pending
        );
    }

    #[test]
    fn projects_routine_status_strip_from_subagent_and_plan_events() {
        let mut app = DesktopAppState::initial("/workspace/demo");

        app.apply_stream_event(
            "chat-1",
            &ev(json!({
                "type": "subagent_start",
                "id": "lane-rust",
                "description": "Upgrade GPUI desktop",
                "totalSteps": 4,
                "worktree": "wt-desktop"
            })),
        );
        app.apply_stream_event(
            "chat-1",
            &ev(json!({
                "type": "subagent_event",
                "id": "lane-rust",
                "event": {
                    "type": "plan",
                    "entries": [
                        { "content": "Session runtime", "status": "completed" },
                        { "content": "State reducer", "status": "completed" },
                        { "content": "GPUI view", "status": "in_progress" },
                        { "content": "Tests", "status": "pending" }
                    ]
                }
            })),
        );

        assert_eq!(app.routines.len(), 1);
        assert_eq!(app.routines[0].lane_id, "lane-rust");
        assert_eq!(app.routines[0].title, "Upgrade GPUI desktop");
        assert_eq!(app.routines[0].state, RoutineState::Running);
        assert_eq!(app.routines[0].completed_steps, 2);
        assert_eq!(app.routines[0].total_steps, 4);
        assert_eq!(app.routines[0].worktree.as_deref(), Some("wt-desktop"));

        app.apply_stream_event(
            "chat-1",
            &ev(json!({
                "type": "subagent_end",
                "id": "lane-rust",
                "output": "All 12 desktop tests green",
                "error": false
            })),
        );
        assert_eq!(app.routines[0].state, RoutineState::Completed);
        assert_eq!(app.routines[0].completed_steps, 4);
        assert_eq!(
            app.routines[0].summary.as_deref(),
            Some("All 12 desktop tests green")
        );
    }

    #[test]
    fn inert_html_export_escapes_hostile_markup() {
        let mut chat = ChatSession::new("c1", "Demo <script>alert(1)</script>", "/ws");
        chat.push_user_prompt("<img src=x onerror=pwned>");
        let html = chat.export_inert_html();
        assert!(html.contains("Content-Security-Policy"));
        assert!(!html.contains("<script>alert(1)</script>"));
        assert!(!html.contains("<img src=x"));
        assert!(html.contains("&lt;img src=x onerror=pwned&gt;"));
    }

    #[test]
    fn attention_summary_tracks_attached_and_remote_approvals_and_jumps_cleanly() {
        let mut app = DesktopAppState::initial("/workspace/demo");
        assert_eq!(app.attention_summary(), AttentionSummary::default());
        assert_eq!(app.jump_to_next_waiting_approval(), None);

        // Background remote session reports 2 pending approvals before attach.
        app.apply_session_list(vec![SessionSummary {
            chat_id: "chat-remote".into(),
            active: true,
            turn_id: Some("t-remote".into()),
            agent: Some("claude".into()),
            model: Some("claude-sonnet-5-5-high".into()),
            active_queue_id: None,
            subscribers: 1,
            buffered_events: 4,
            pending_approvals: 2,
        }]);

        // Another attached chat receives a local ApprovalRequired event.
        app.apply_stream_event(
            "chat-z",
            &ev(json!({
                "type": "approval_required",
                "actionId": "act-z1",
                "tool": "Bash",
                "command": "cargo test"
            })),
        );

        let summary = app.attention_summary();
        assert_eq!(summary.total_pending_approvals, 3);
        assert_eq!(summary.sessions_waiting, 2);
        assert_eq!(summary.active_chat_pending, 0);
        assert_eq!(summary.other_sessions_waiting, 2);
        assert_eq!(summary.next_waiting_chat_id.as_deref(), Some("chat-remote"));

        // First jump goes to chat-remote, second jump cycles to chat-z.
        assert_eq!(
            app.jump_to_next_waiting_approval().as_deref(),
            Some("chat-remote")
        );
        assert_eq!(app.active_chat_id, "chat-remote");
        assert_eq!(
            app.jump_to_next_waiting_approval().as_deref(),
            Some("chat-z")
        );
        assert_eq!(app.active_chat_id, "chat-z");

        // Settling the approval clears chat-z attention cleanly.
        assert!(app.settle_approval_locally(Some("chat-z"), "act-z1"));
        assert!(!app.chats.get("chat-z").unwrap().needs_attention());
        let after_settle = app.attention_summary();
        assert_eq!(after_settle.total_pending_approvals, 2);
        assert_eq!(after_settle.sessions_waiting, 1);
        assert_eq!(
            after_settle.next_waiting_chat_id.as_deref(),
            Some("chat-remote")
        );
    }
}
