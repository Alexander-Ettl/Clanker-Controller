//! Client-side desktop state reducer driven by `clanker_protocol::StreamEvent`.
//!
//! Pure Rust (zero GUI dependencies) so every streaming transition, approval
//! lifecycle, model selection, and inert HTML share export is unit-tested
//! headlessly on every CI runner.

use std::collections::BTreeMap;

use clanker_protocol::events::StreamEvent;
use serde::{Deserialize, Serialize};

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
    pub tool: String,
    pub summary: String,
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
    pub items: Vec<TranscriptItem>,
    pub pending_approval: Option<PendingApproval>,
    pub total_tokens: Option<u64>,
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
            items: Vec::new(),
            pending_approval: None,
            total_tokens: None,
        }
    }

    pub fn push_user_prompt(&mut self, text: impl Into<String>) {
        let prompt = text.into();
        if self.items.is_empty() && self.title == "New chat" {
            let trimmed: String = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
            if !trimmed.is_empty() {
                self.title = trimmed.chars().take(54).collect();
            }
        }
        self.items.push(TranscriptItem {
            role: MessageRole::User,
            text: prompt,
        });
        self.running = true;
    }

    /// Applies one `clanker_protocol::StreamEvent` from `clankerd` into this chat.
    pub fn apply_event(&mut self, event: &StreamEvent) {
        match event {
            StreamEvent::Delta { text, .. } => {
                if let Some(last) = self.items.last_mut() {
                    if matches!(last.role, MessageRole::Assistant) {
                        last.text.push_str(text);
                        return;
                    }
                }
                self.items.push(TranscriptItem {
                    role: MessageRole::Assistant,
                    text: text.clone(),
                });
            }
            StreamEvent::Thought { text, .. } => {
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
                self.items.push(TranscriptItem {
                    role: MessageRole::User,
                    text: text.clone(),
                });
            }
            StreamEvent::ToolStart(payload) => {
                let summary = payload
                    .title
                    .clone()
                    .or_else(|| payload.command.clone())
                    .or_else(|| payload.file.clone())
                    .unwrap_or_default();
                self.items.push(TranscriptItem {
                    role: MessageRole::Tool {
                        tool_id: payload.tool_id.clone(),
                        name: payload.name.clone(),
                        done: false,
                        failed: false,
                    },
                    text: summary,
                });
            }
            StreamEvent::ToolEnd(payload) => {
                let output = payload.output.clone().unwrap_or_default();
                let failed = payload.error.unwrap_or(false);
                if let Some(target) = self.items.iter_mut().rev().find(|item| {
                    matches!(
                        &item.role,
                        MessageRole::Tool { tool_id, done: false, .. }
                            if payload.tool_id.is_none() || *tool_id == payload.tool_id
                    )
                }) {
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
                } else {
                    self.items.push(TranscriptItem {
                        role: MessageRole::Tool {
                            tool_id: payload.tool_id.clone(),
                            name: payload.name.clone().unwrap_or_else(|| "Tool".into()),
                            done: true,
                            failed,
                        },
                        text: output,
                    });
                }
            }
            StreamEvent::ApprovalRequired(payload) => {
                self.pending_approval = Some(PendingApproval {
                    action_id: payload.action_id.clone(),
                    tool: payload.tool.clone().unwrap_or_else(|| "Action".into()),
                    summary: payload
                        .description
                        .clone()
                        .or_else(|| payload.command.clone())
                        .or_else(|| payload.file.clone())
                        .unwrap_or_else(|| "Approval required".into()),
                });
            }
            StreamEvent::ApprovalCancelled { action_id, .. } => {
                if self
                    .pending_approval
                    .as_ref()
                    .is_some_and(|p| p.action_id == *action_id)
                {
                    self.pending_approval = None;
                }
            }
            StreamEvent::Notice { text, .. } | StreamEvent::ProviderNotice { text, .. } => {
                self.items.push(TranscriptItem {
                    role: MessageRole::Notice,
                    text: text.clone(),
                });
            }
            StreamEvent::TokenUsage { total_tokens, .. } => {
                self.total_tokens = Some(*total_tokens);
            }
            StreamEvent::TurnComplete(payload) => {
                self.running = false;
                self.pending_approval = None;
                if let Some(total) = payload.total_tokens {
                    self.total_tokens = Some(total);
                }
            }
            _ => {}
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

/// Top-level desktop app state shared between the GPUI view and daemon worker.
#[derive(Debug, Clone)]
pub struct DesktopAppState {
    pub theme: ThemeMode,
    pub daemon_connected: bool,
    pub daemon_endpoint: Option<String>,
    pub active_chat_id: String,
    pub chats: BTreeMap<String, ChatSession>,
    pub models: Vec<ModelChoice>,
    pub composer_draft: String,
}

impl DesktopAppState {
    pub fn initial(project_root: impl Into<String>) -> Self {
        let chat = ChatSession::new("chat-1", "New chat", project_root);
        let mut chats = BTreeMap::new();
        chats.insert(chat.id.clone(), chat);
        Self {
            theme: ThemeMode::Ink,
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
            composer_draft: String::new(),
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
        let id = format!("chat-{}", self.chats.len() + 1);
        let chat = ChatSession::new(id.clone(), "New chat", project_root);
        self.chats.insert(id.clone(), chat);
        self.active_chat_id = id.clone();
        id
    }

    pub fn apply_stream_event(&mut self, chat_id: &str, event: &StreamEvent) {
        if let Some(chat) = self.chats.get_mut(chat_id) {
            chat.apply_event(event);
        }
    }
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
    use serde_json::json;

    fn ev(value: serde_json::Value) -> StreamEvent {
        serde_json::from_value(value).expect("valid StreamEvent JSON")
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
            &ev(json!({ "type": "approval_required", "actionId": "act-1", "tool": "Shell", "toolId": "t1", "description": "Run cargo test" })),
        );
        assert_eq!(
            app.active_chat()
                .unwrap()
                .pending_approval
                .as_ref()
                .unwrap()
                .action_id,
            "act-1"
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
        assert!(chat.pending_approval.is_none());
        assert_eq!(chat.total_tokens, Some(4200));
        assert_eq!(chat.items.len(), 3);
        assert_eq!(chat.items[1].text, "Running cargo test...");
        assert!(chat.items[2].text.contains("test result: ok"));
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
}
