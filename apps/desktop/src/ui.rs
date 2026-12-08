//! Native GPUI desktop shell (`--features gpui-ui`).
//!
//! Renders Clanker Controller's Ink & Paper aesthetic on top of `DesktopAppState`,
//! `DesktopSessionRuntime` (`clankerd` shared sessions), and `PreviewSurface`,
//! keeping all core protocol/state/session/preview logic decoupled from GPUI types.

#![cfg(feature = "gpui-ui")]

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use clanker_protocol::StopMode;
use gpui::{
    div, prelude::*, px, rgb, App, Application, AsyncApp, Context, FocusHandle, Focusable,
    FontWeight, KeyDownEvent, MouseButton, Task, WeakEntity, Window, WindowBounds, WindowOptions,
};

use crate::preview::{HybridPreviewSurface, PreviewKind, PreviewSurface, ThumbnailState};
use crate::session::{ApprovalScope, DesktopSessionRuntime, SendTurnRequest};
use crate::state::{
    ComposerSubmission, DesktopAppState, DiffCard, MessageRole, PendingApproval, PreviewCard,
    RoutineState, ThemeMode,
};

struct Palette {
    bg: gpui::Rgba,
    surface: gpui::Rgba,
    surface_alt: gpui::Rgba,
    border: gpui::Rgba,
    ink: gpui::Rgba,
    muted: gpui::Rgba,
    accent: gpui::Rgba,
    success: gpui::Rgba,
    danger: gpui::Rgba,
    warning: gpui::Rgba,
}

impl Palette {
    fn for_theme(theme: ThemeMode) -> Self {
        match theme {
            ThemeMode::Ink => Self {
                bg: rgb(0x0f1014),
                surface: rgb(0x161822),
                surface_alt: rgb(0x1d202d),
                border: rgb(0x272a36),
                ink: rgb(0xecebe7),
                muted: rgb(0x9c9b94),
                accent: rgb(0xffa66b),
                success: rgb(0x52c48a),
                danger: rgb(0xe06c75),
                warning: rgb(0xe5c07b),
            },
            ThemeMode::Paper => Self {
                bg: rgb(0xf4f2ec),
                surface: rgb(0xfbfaf7),
                surface_alt: rgb(0xeeeae0),
                border: rgb(0xdcd8ce),
                ink: rgb(0x16161a),
                muted: rgb(0x5f5e5a),
                accent: rgb(0xc4552a),
                success: rgb(0x227a4d),
                danger: rgb(0xb8333a),
                warning: rgb(0x9a6b16),
            },
        }
    }
}

pub struct ClankerWindow {
    state: DesktopAppState,
    runtime: Option<DesktopSessionRuntime>,
    preview_surface: Arc<dyn PreviewSurface>,
    focus_handle: FocusHandle,
    _poll_task: Option<Task<()>>,
}

impl ClankerWindow {
    pub fn new(
        mut state: DesktopAppState,
        runtime: Option<DesktopSessionRuntime>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let cache_dir = std::env::temp_dir().join("clanker-desktop-previews");
        let preview_surface: Arc<dyn PreviewSurface> = Arc::new(HybridPreviewSurface::new(
            cache_dir,
            Some(Path::new(&state.default_project_root)),
        ));
        if let Some(rt) = &runtime {
            state.daemon_connected = true;
            state.daemon_endpoint = Some(rt.endpoint().to_owned());
            rt.drain_and_apply(&mut state);
        }
        state.refresh_active_previews(preview_surface.as_ref());

        let focus_handle = cx.focus_handle();
        focus_handle.focus(window);

        let poll_task = if runtime.is_some() {
            Some(cx.spawn(poll_runtime_loop))
        } else {
            None
        };

        Self {
            state,
            runtime,
            preview_surface,
            focus_handle,
            _poll_task: poll_task,
        }
    }

    fn poll_runtime(&mut self, cx: &mut Context<Self>) {
        if let Some(rt) = &self.runtime {
            let applied = rt.drain_and_apply(&mut self.state);
            if applied > 0 {
                self.state
                    .refresh_active_previews(self.preview_surface.as_ref());
                cx.notify();
            }
        }
    }

    fn select_session(&mut self, chat_id: &str, cx: &mut Context<Self>) {
        self.state.set_active_chat(chat_id);
        if let Some(rt) = &self.runtime {
            let _ = rt.switch_session(chat_id);
        }
        self.state
            .refresh_active_previews(self.preview_surface.as_ref());
        cx.notify();
    }

    fn create_new_chat(&mut self, cx: &mut Context<Self>) {
        let root = self.state.default_project_root.clone();
        let chat_id = self.state.create_chat(root);
        if let Some(rt) = &self.runtime {
            let _ = rt.switch_session(&chat_id);
        }
        cx.notify();
    }

    fn refresh_sessions(&mut self, cx: &mut Context<Self>) {
        if let Some(rt) = &self.runtime {
            let _ = rt.refresh_sessions();
        }
        cx.notify();
    }

    fn submit_composer(&mut self, cx: &mut Context<Self>) {
        let Some(submission) = self.state.submit_composer() else {
            return;
        };
        if let ComposerSubmission::SendNow {
            chat_id,
            text,
            model_id,
        } = submission
        {
            let cwd = self
                .state
                .chats
                .get(&chat_id)
                .map(|c| c.project_root.clone())
                .unwrap_or_else(|| self.state.default_project_root.clone());
            if let Some(rt) = &self.runtime {
                let req = SendTurnRequest::from_model(chat_id, text, cwd, &model_id);
                let _ = rt.send_turn(req);
            }
        }
        self.state
            .refresh_active_previews(self.preview_surface.as_ref());
        cx.notify();
    }

    fn stop_active_turn(&mut self, cx: &mut Context<Self>) {
        let chat_id = self.state.active_chat_id.clone();
        if let Some(rt) = &self.runtime {
            let _ = rt.stop_turn(&chat_id, StopMode::Interrupt);
        }
        cx.notify();
    }

    fn respond_approval(
        &mut self,
        action_id: &str,
        allow: bool,
        scope: ApprovalScope,
        cx: &mut Context<Self>,
    ) {
        let chat_id = self.state.active_chat_id.clone();
        self.state
            .settle_approval_locally(Some(&chat_id), action_id);
        if let Some(rt) = &self.runtime {
            let _ = rt.respond_approval_for_chat(Some(&chat_id), action_id, allow, scope);
        }
        cx.notify();
    }

    fn open_inspector(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        if let Err(err) = self
            .state
            .open_preview_inspector(self.preview_surface.as_ref(), &path)
        {
            if let Some(chat) = self.state.active_chat_mut() {
                chat.items.push(crate::state::TranscriptItem {
                    role: MessageRole::Notice,
                    text: format!("Preview inspector error ({}): {err}", path.display()),
                });
            }
            cx.notify();
        }
    }

    fn handle_key_down(&mut self, event: &KeyDownEvent, cx: &mut Context<Self>) {
        let stroke = &event.keystroke;
        match stroke.key.as_str() {
            "enter" => {
                if stroke.modifiers.shift {
                    self.state.insert_newline();
                    cx.notify();
                } else {
                    self.submit_composer(cx);
                }
            }
            "backspace" => {
                self.state.backspace();
                cx.notify();
            }
            "left" => {
                self.state.move_cursor_left();
                cx.notify();
            }
            "right" => {
                self.state.move_cursor_right();
                cx.notify();
            }
            "escape" => {
                if self.state.is_busy() {
                    self.stop_active_turn(cx);
                }
            }
            _ => {
                if !stroke.modifiers.control && !stroke.modifiers.alt {
                    if let Some(text) = &stroke.key_char {
                        if !text.is_empty() && !text.chars().all(char::is_control) {
                            self.state.insert_str(text);
                            cx.notify();
                        }
                    }
                }
            }
        }
    }
}

async fn poll_runtime_loop(this: WeakEntity<ClankerWindow>, cx: &mut AsyncApp) {
    loop {
        cx.background_executor()
            .timer(Duration::from_millis(50))
            .await;
        let alive = this
            .update(cx, |view, cx| {
                view.poll_runtime(cx);
            })
            .is_ok();
        if !alive {
            break;
        }
    }
}

impl Focusable for ClankerWindow {
    fn focus_handle(&self, _cx: &App) -> FocusHandle {
        self.focus_handle.clone()
    }
}

impl Render for ClankerWindow {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let view_cx: &Context<Self> = cx;
        let palette = Palette::for_theme(self.state.theme);
        let active_chat_id = self.state.active_chat_id.clone();
        let active = self.state.active_chat().cloned();
        let title = active
            .as_ref()
            .map(|c| c.title.clone())
            .unwrap_or_else(|| "Clanker Controller".to_owned());
        let daemon_badge = if self.state.daemon_connected {
            "clankerd · shared"
        } else {
            "clankerd · standby"
        };
        let is_busy = self.state.is_busy();
        let queued_count = self.state.queued_count_for(&self.state.active_chat_id);
        let model_label = self
            .state
            .selected_model_choice()
            .map(|m| m.label.clone())
            .unwrap_or_else(|| self.state.selected_model.clone());

        let focus_handle = self.focus_handle.clone();
        let chats_snapshot: Vec<_> = self.state.chats.values().cloned().collect();
        let routines_snapshot = self.state.routines.clone();
        let pending_approvals: Vec<PendingApproval> = active
            .as_ref()
            .map(|c| c.pending_approvals.clone())
            .unwrap_or_default();
        let diff_cards: Vec<DiffCard> = active
            .as_ref()
            .map(|c| c.diff_cards.clone())
            .unwrap_or_default();
        let preview_cards: Vec<PreviewCard> = active
            .as_ref()
            .map(|c| c.preview_cards.clone())
            .unwrap_or_default();
        let total_tokens = active.as_ref().and_then(|c| c.total_tokens);
        let items = active.as_ref().map(|c| c.items.clone()).unwrap_or_default();

        let composer_display = if self.state.composer_text.is_empty() {
            "Ask Claude, Codex, Gemini, or Copilot… (Enter to send, Shift+Enter for newline)"
                .to_owned()
        } else {
            format!("{}|", self.state.composer_text)
        };
        let composer_empty = self.state.composer_text.is_empty();

        div()
            .flex()
            .size_full()
            .bg(palette.bg)
            .text_color(palette.ink)
            .track_focus(&focus_handle)
            .on_key_down(view_cx.listener(|this, event: &KeyDownEvent, _window, cx| {
                this.handle_key_down(event, cx);
            }))
            // Sidebar: live shared sessions + routine status strip
            .child(
                div()
                    .flex()
                    .flex_col()
                    .w(px(268.0))
                    .h_full()
                    .p(px(14.0))
                    .gap(px(10.0))
                    .bg(palette.surface)
                    .border_r_1()
                    .border_color(palette.border)
                    .child(
                        div()
                            .flex()
                            .justify_between()
                            .items_center()
                            .child(
                                div()
                                    .text_sm()
                                    .font_weight(FontWeight::BOLD)
                                    .child("Clanker Controller"),
                            )
                            .child(
                                div()
                                    .px(px(8.0))
                                    .py(px(4.0))
                                    .rounded(px(6.0))
                                    .border_1()
                                    .border_color(palette.border)
                                    .text_xs()
                                    .text_color(palette.muted)
                                    .cursor_pointer()
                                    .on_mouse_down(
                                        MouseButton::Left,
                                        view_cx.listener(|this, _ev, _window, cx| {
                                            this.state.toggle_theme();
                                            cx.notify();
                                        }),
                                    )
                                    .child(match self.state.theme {
                                        ThemeMode::Ink => "Paper",
                                        ThemeMode::Paper => "Ink",
                                    }),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .justify_between()
                            .items_center()
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(6.0))
                                    .child(div().w(px(8.0)).h(px(8.0)).rounded(px(999.0)).bg(
                                        if self.state.daemon_connected {
                                            palette.success
                                        } else {
                                            palette.muted
                                        },
                                    ))
                                    .child(
                                        div()
                                            .text_xs()
                                            .text_color(palette.muted)
                                            .child(daemon_badge),
                                    ),
                            )
                            .child(
                                div()
                                    .flex()
                                    .gap(px(6.0))
                                    .child(
                                        div()
                                            .px(px(6.0))
                                            .py(px(3.0))
                                            .rounded(px(6.0))
                                            .border_1()
                                            .border_color(palette.border)
                                            .text_xs()
                                            .text_color(palette.muted)
                                            .cursor_pointer()
                                            .on_mouse_down(
                                                MouseButton::Left,
                                                view_cx.listener(|this, _ev, _window, cx| {
                                                    this.refresh_sessions(cx);
                                                }),
                                            )
                                            .child("Sync"),
                                    )
                                    .child(
                                        div()
                                            .px(px(6.0))
                                            .py(px(3.0))
                                            .rounded(px(6.0))
                                            .border_1()
                                            .border_color(palette.accent)
                                            .text_xs()
                                            .text_color(palette.accent)
                                            .cursor_pointer()
                                            .on_mouse_down(
                                                MouseButton::Left,
                                                view_cx.listener(|this, _ev, _window, cx| {
                                                    this.create_new_chat(cx);
                                                }),
                                            )
                                            .child("+ New"),
                                    ),
                            ),
                    )
                    // Sessions list
                    .child(
                        div()
                            .id("sidebar-sessions")
                            .flex()
                            .flex_col()
                            .flex_1()
                            .gap(px(6.0))
                            .overflow_y_scroll()
                            .children(chats_snapshot.into_iter().map(|chat| {
                                let selected = chat.id == active_chat_id;
                                let chat_id_for_click = chat.id.clone();
                                let sub_badge = if chat.subscribers > 0 {
                                    format!("{} sub", chat.subscribers)
                                } else {
                                    "local".to_owned()
                                };
                                let approval_count = chat.pending_approvals.len();

                                div()
                                    .flex()
                                    .flex_col()
                                    .gap(px(4.0))
                                    .px(px(10.0))
                                    .py(px(8.0))
                                    .rounded(px(8.0))
                                    .bg(if selected {
                                        palette.surface_alt
                                    } else {
                                        palette.surface
                                    })
                                    .border_1()
                                    .border_color(if selected {
                                        palette.accent
                                    } else {
                                        palette.border
                                    })
                                    .cursor_pointer()
                                    .on_mouse_down(
                                        MouseButton::Left,
                                        view_cx.listener(move |this, _ev, _window, cx| {
                                            this.select_session(&chat_id_for_click, cx);
                                        }),
                                    )
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .justify_between()
                                            .gap(px(6.0))
                                            .child(
                                                div()
                                                    .flex()
                                                    .items_center()
                                                    .gap(px(6.0))
                                                    .overflow_hidden()
                                                    .child(
                                                        div()
                                                            .w(px(7.0))
                                                            .h(px(7.0))
                                                            .flex_shrink_0()
                                                            .rounded(px(999.0))
                                                            .bg(if chat.running {
                                                                palette.success
                                                            } else {
                                                                palette.border
                                                            }),
                                                    )
                                                    .child(
                                                        div().text_xs().child(chat.title.clone()),
                                                    ),
                                            )
                                            .child(
                                                div()
                                                    .text_xs()
                                                    .text_color(palette.muted)
                                                    .flex_shrink_0()
                                                    .child(sub_badge),
                                            ),
                                    )
                                    .children((approval_count > 0).then(|| {
                                        div()
                                            .text_xs()
                                            .text_color(palette.warning)
                                            .child(format!("{approval_count} approval pending"))
                                    }))
                            })),
                    )
                    // Routine status strip in sidebar
                    .children((!routines_snapshot.is_empty()).then(|| {
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(6.0))
                            .p(px(10.0))
                            .rounded(px(10.0))
                            .bg(palette.surface_alt)
                            .border_1()
                            .border_color(palette.border)
                            .child(
                                div()
                                    .text_xs()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(palette.muted)
                                    .child("ROUTINES & LANES"),
                            )
                            .children(routines_snapshot.iter().map(|routine| {
                                let state_color = match routine.state {
                                    RoutineState::Running => palette.accent,
                                    RoutineState::Completed => palette.success,
                                    RoutineState::Failed => palette.danger,
                                    RoutineState::Pending => palette.muted,
                                };
                                let progress = if routine.total_steps > 0 {
                                    format!("{}/{}", routine.completed_steps, routine.total_steps)
                                } else {
                                    format!("{:?}", routine.state)
                                };
                                let mut meta = progress;
                                if let Some(wt) = &routine.worktree {
                                    meta.push_str(" · ");
                                    meta.push_str(wt);
                                }
                                div().flex().flex_col().gap(px(2.0)).child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .justify_between()
                                        .gap(px(6.0))
                                        .child(
                                            div()
                                                .flex()
                                                .items_center()
                                                .gap(px(5.0))
                                                .child(
                                                    div()
                                                        .w(px(6.0))
                                                        .h(px(6.0))
                                                        .rounded(px(999.0))
                                                        .bg(state_color),
                                                )
                                                .child(
                                                    div().text_xs().child(routine.title.clone()),
                                                ),
                                        )
                                        .child(div().text_xs().text_color(state_color).child(meta)),
                                )
                            }))
                    })),
            )
            // Main chat column
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .h_full()
                    .p(px(20.0))
                    .gap(px(12.0))
                    // Header
                    .child(
                        div()
                            .flex()
                            .justify_between()
                            .items_center()
                            .pb(px(10.0))
                            .border_b_1()
                            .border_color(palette.border)
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(8.0))
                                    .child(
                                        div()
                                            .text_base()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .child(title),
                                    )
                                    .children(is_busy.then(|| {
                                        div()
                                            .px(px(8.0))
                                            .py(px(2.0))
                                            .rounded(px(999.0))
                                            .bg(palette.surface_alt)
                                            .border_1()
                                            .border_color(palette.accent)
                                            .text_xs()
                                            .text_color(palette.accent)
                                            .child("Streaming")
                                    })),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(10.0))
                                    .children(total_tokens.map(|tok| {
                                        div()
                                            .text_xs()
                                            .text_color(palette.muted)
                                            .child(format!("{tok} tok"))
                                    }))
                                    .child(
                                        div()
                                            .text_xs()
                                            .text_color(palette.muted)
                                            .child("GPUI Native · Hybrid 3D"),
                                    ),
                            ),
                    )
                    // Streaming transcript + inline diff & 3D PreviewSurface cards
                    .child(
                        div()
                            .id("transcript-scroll")
                            .flex()
                            .flex_col()
                            .flex_1()
                            .gap(px(10.0))
                            .overflow_y_scroll()
                            .children(items.into_iter().enumerate().map(|(idx, item)| {
                                let (label, badge_color) = match &item.role {
                                    MessageRole::User => ("You".to_owned(), palette.accent),
                                    MessageRole::Assistant => ("Assistant".to_owned(), palette.ink),
                                    MessageRole::Thought => ("Thought".to_owned(), palette.muted),
                                    MessageRole::Tool {
                                        name, done, failed, ..
                                    } => {
                                        let status = if *failed {
                                            "failed"
                                        } else if *done {
                                            "ok"
                                        } else {
                                            "running"
                                        };
                                        let color = if *failed {
                                            palette.danger
                                        } else if *done {
                                            palette.success
                                        } else {
                                            palette.warning
                                        };
                                        (format!("Tool · {name} ({status})"), color)
                                    }
                                    MessageRole::Notice => ("Notice".to_owned(), palette.warning),
                                };

                                let matching_diffs: Vec<DiffCard> = diff_cards
                                    .iter()
                                    .filter(|d| d.item_index == Some(idx))
                                    .cloned()
                                    .collect();
                                let matching_previews: Vec<PreviewCard> = preview_cards
                                    .iter()
                                    .filter(|p| p.item_index == Some(idx))
                                    .cloned()
                                    .collect();

                                div()
                                    .flex()
                                    .flex_col()
                                    .gap(px(8.0))
                                    .child(
                                        div()
                                            .flex()
                                            .flex_col()
                                            .gap(px(4.0))
                                            .p(px(12.0))
                                            .rounded(px(12.0))
                                            .bg(if matches!(item.role, MessageRole::User) {
                                                palette.surface_alt
                                            } else {
                                                palette.surface
                                            })
                                            .border_1()
                                            .border_color(palette.border)
                                            .child(
                                                div()
                                                    .text_xs()
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(badge_color)
                                                    .child(label),
                                            )
                                            .child(div().text_sm().child(item.text)),
                                    )
                                    .children(
                                        matching_diffs
                                            .into_iter()
                                            .map(|card| render_diff_card(&palette, card)),
                                    )
                                    .children(
                                        matching_previews.into_iter().map(|card| {
                                            render_preview_card(&palette, card, view_cx)
                                        }),
                                    )
                            }))
                            // Any diff/preview cards without an item_index
                            .children(
                                diff_cards
                                    .into_iter()
                                    .filter(|d| d.item_index.is_none())
                                    .map(|card| render_diff_card(&palette, card)),
                            )
                            .children(
                                preview_cards
                                    .into_iter()
                                    .filter(|p| p.item_index.is_none())
                                    .map(|card| render_preview_card(&palette, card, view_cx)),
                            ),
                    )
                    // Interactive Approval bar
                    .children(pending_approvals.first().cloned().map(|approval| {
                        let extra_count = pending_approvals.len().saturating_sub(1);
                        let action_once = approval.action_id.clone();
                        let action_always = approval.action_id.clone();
                        let action_reject = approval.action_id.clone();
                        let detail = approval
                            .command
                            .clone()
                            .unwrap_or_else(|| approval.summary.clone());

                        div()
                            .flex()
                            .flex_col()
                            .gap(px(8.0))
                            .p(px(12.0))
                            .rounded(px(12.0))
                            .bg(palette.surface_alt)
                            .border_1()
                            .border_color(palette.warning)
                            .child(
                                div()
                                    .flex()
                                    .justify_between()
                                    .items_center()
                                    .child(
                                        div()
                                            .text_xs()
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(palette.warning)
                                            .child(format!(
                                                "Approval required · {}",
                                                approval.tool_name
                                            )),
                                    )
                                    .children((extra_count > 0).then(|| {
                                        div()
                                            .text_xs()
                                            .text_color(palette.muted)
                                            .child(format!("+{extra_count} more"))
                                    })),
                            )
                            .child(div().text_sm().child(detail))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(8.0))
                                    .child(
                                        div()
                                            .px(px(10.0))
                                            .py(px(6.0))
                                            .rounded(px(8.0))
                                            .bg(palette.success)
                                            .text_xs()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(palette.bg)
                                            .cursor_pointer()
                                            .on_mouse_down(
                                                MouseButton::Left,
                                                view_cx.listener(move |this, _ev, _window, cx| {
                                                    this.respond_approval(
                                                        &action_once,
                                                        true,
                                                        ApprovalScope::Once,
                                                        cx,
                                                    );
                                                }),
                                            )
                                            .child("Allow once"),
                                    )
                                    .children(approval.can_always_allow.then(|| {
                                        div()
                                            .px(px(10.0))
                                            .py(px(6.0))
                                            .rounded(px(8.0))
                                            .border_1()
                                            .border_color(palette.success)
                                            .text_xs()
                                            .text_color(palette.success)
                                            .cursor_pointer()
                                            .on_mouse_down(
                                                MouseButton::Left,
                                                view_cx.listener(move |this, _ev, _window, cx| {
                                                    this.respond_approval(
                                                        &action_always,
                                                        true,
                                                        ApprovalScope::Always,
                                                        cx,
                                                    );
                                                }),
                                            )
                                            .child("Allow always")
                                    }))
                                    .child(
                                        div()
                                            .px(px(10.0))
                                            .py(px(6.0))
                                            .rounded(px(8.0))
                                            .border_1()
                                            .border_color(palette.danger)
                                            .text_xs()
                                            .text_color(palette.danger)
                                            .cursor_pointer()
                                            .on_mouse_down(
                                                MouseButton::Left,
                                                view_cx.listener(move |this, _ev, _window, cx| {
                                                    this.respond_approval(
                                                        &action_reject,
                                                        false,
                                                        ApprovalScope::Once,
                                                        cx,
                                                    );
                                                }),
                                            )
                                            .child("Reject"),
                                    ),
                            )
                    }))
                    // Live streaming Dynamic Island composer dock
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(10.0))
                            .px(px(14.0))
                            .py(px(12.0))
                            .rounded(px(16.0))
                            .bg(palette.surface)
                            .border_1()
                            .border_color(if is_busy {
                                palette.accent
                            } else {
                                palette.border
                            })
                            .on_mouse_down(
                                MouseButton::Left,
                                view_cx.listener(|this, _ev, window, cx| {
                                    this.focus_handle.focus(window);
                                    cx.notify();
                                }),
                            )
                            .child(
                                div()
                                    .text_sm()
                                    .text_color(if composer_empty {
                                        palette.muted
                                    } else {
                                        palette.ink
                                    })
                                    .child(composer_display),
                            )
                            .child(
                                div()
                                    .flex()
                                    .justify_between()
                                    .items_center()
                                    .gap(px(8.0))
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap(px(8.0))
                                            .child(
                                                div()
                                                    .px(px(10.0))
                                                    .py(px(4.0))
                                                    .rounded(px(999.0))
                                                    .bg(palette.surface_alt)
                                                    .border_1()
                                                    .border_color(palette.border)
                                                    .text_xs()
                                                    .text_color(palette.ink)
                                                    .cursor_pointer()
                                                    .on_mouse_down(
                                                        MouseButton::Left,
                                                        view_cx.listener(
                                                            |this, _ev, _window, cx| {
                                                                this.state.cycle_model();
                                                                cx.notify();
                                                            },
                                                        ),
                                                    )
                                                    .child(format!("Model · {model_label}")),
                                            )
                                            .children((queued_count > 0).then(|| {
                                                div()
                                                    .px(px(8.0))
                                                    .py(px(4.0))
                                                    .rounded(px(999.0))
                                                    .bg(palette.surface_alt)
                                                    .border_1()
                                                    .border_color(palette.accent)
                                                    .text_xs()
                                                    .text_color(palette.accent)
                                                    .child(format!("{queued_count} queued"))
                                            })),
                                    )
                                    .child(
                                        div()
                                            .px(px(12.0))
                                            .py(px(6.0))
                                            .rounded(px(10.0))
                                            .bg(if is_busy && composer_empty {
                                                palette.danger
                                            } else {
                                                palette.accent
                                            })
                                            .text_xs()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(palette.bg)
                                            .cursor_pointer()
                                            .on_mouse_down(
                                                MouseButton::Left,
                                                view_cx.listener(|this, _ev, _window, cx| {
                                                    if this.state.is_busy()
                                                        && this
                                                            .state
                                                            .composer_text
                                                            .trim()
                                                            .is_empty()
                                                    {
                                                        this.stop_active_turn(cx);
                                                    } else {
                                                        this.submit_composer(cx);
                                                    }
                                                }),
                                            )
                                            .child(if is_busy && composer_empty {
                                                "Stop"
                                            } else if is_busy {
                                                "Queue"
                                            } else {
                                                "Send"
                                            }),
                                    ),
                            ),
                    ),
            )
    }
}

fn render_diff_card(palette: &Palette, card: DiffCard) -> impl IntoElement {
    div()
        .flex()
        .flex_col()
        .gap(px(6.0))
        .p(px(10.0))
        .rounded(px(10.0))
        .bg(palette.surface_alt)
        .border_1()
        .border_color(palette.border)
        .child(
            div()
                .flex()
                .justify_between()
                .items_center()
                .child(
                    div()
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(format!("Diff · {}", card.file)),
                )
                .child(
                    div()
                        .flex()
                        .gap(px(6.0))
                        .child(
                            div()
                                .text_xs()
                                .text_color(palette.success)
                                .child(format!("+{}", card.added)),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(palette.danger)
                                .child(format!("-{}", card.removed)),
                        ),
                ),
        )
        .children(card.preview_lines.into_iter().map(|line| {
            let color = if line.starts_with('+') {
                palette.success
            } else if line.starts_with('-') {
                palette.danger
            } else {
                palette.muted
            };
            div().text_xs().text_color(color).child(line)
        }))
}

fn render_preview_card(
    palette: &Palette,
    card: PreviewCard,
    cx: &Context<ClankerWindow>,
) -> impl IntoElement {
    let kind_label = match card.kind {
        PreviewKind::Cad3d => "3D CAD",
        PreviewKind::Cad2d => "2D CAD",
        PreviewKind::Blender => "Blender",
    };
    let thumb_label = match &card.thumbnail {
        ThumbnailState::Cached(path) => format!("Thumbnail cached · {}", path.display()),
        ThumbnailState::Pending => "Thumbnail pending (Hybrid PreviewSurface)".to_owned(),
    };
    let asset_path = card.path.clone();

    div()
        .flex()
        .justify_between()
        .items_center()
        .gap(px(10.0))
        .p(px(10.0))
        .rounded(px(10.0))
        .bg(palette.surface_alt)
        .border_1()
        .border_color(palette.accent)
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(3.0))
                .child(
                    div()
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(format!("{kind_label} · {}", card.display_name)),
                )
                .child(div().text_xs().text_color(palette.muted).child(thumb_label)),
        )
        .child(
            div()
                .px(px(10.0))
                .py(px(6.0))
                .rounded(px(8.0))
                .border_1()
                .border_color(palette.accent)
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(palette.accent)
                .cursor_pointer()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, _ev, _window, cx| {
                        this.open_inspector(asset_path.clone(), cx);
                    }),
                )
                .child("Open Inspector"),
        )
}

pub fn launch_gpui(state: DesktopAppState, runtime: Option<DesktopSessionRuntime>) {
    Application::new().run(move |cx: &mut App| {
        let bounds = WindowBounds::windowed(gpui::Bounds::centered(
            None,
            gpui::size(px(1180.0), px(760.0)),
            cx,
        ));
        cx.open_window(
            WindowOptions {
                window_bounds: Some(bounds),
                ..Default::default()
            },
            |window, cx| cx.new(|cx| ClankerWindow::new(state, runtime, window, cx)),
        )
        .expect("open Clanker Desktop window");
    });
}
