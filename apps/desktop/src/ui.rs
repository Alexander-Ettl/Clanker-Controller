//! Native GPUI desktop shell (`--features gpui-ui`).
//!
//! Renders Clanker Controller's compact Apple / Liquid-Glass-inspired Ink & Paper
//! desktop chrome on top of `DesktopAppState`, `DesktopSessionRuntime` (`clankerd`
//! shared sessions), and `PreviewSurface`, keeping all core protocol/state/session
//! logic decoupled from GPUI types.

#![cfg(feature = "gpui-ui")]

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use clanker_protocol::StopMode;
use gpui::{
    div, prelude::*, px, rgb, App, Application, AsyncApp, Context, FocusHandle, Focusable,
    FontWeight, KeyDownEvent, MouseButton, Task, WeakEntity, Window, WindowBounds, WindowOptions,
};

use crate::clanker_ui::{
    extract_segments, format_number, interpolate_template, unicode_sparkline, ActionSpec,
    CompareCell, PreparedBlock, TranscriptSegment, UiBlockKind, UiBlockOutcome,
};
use crate::preview::{HybridPreviewSurface, PreviewKind, PreviewSurface, ThumbnailState};
use crate::session::{ApprovalScope, DesktopSessionRuntime, SendTurnRequest};
use crate::state::{
    AttentionSummary, ComposerSubmission, DesktopAppState, DiffCard, MessageRole, PendingApproval,
    PreviewCard, RoutineState, ThemeMode,
};

#[derive(Clone, Copy)]
struct Palette {
    bg: gpui::Rgba,
    sidebar: gpui::Rgba,
    surface: gpui::Rgba,
    surface_alt: gpui::Rgba,
    well: gpui::Rgba,
    border: gpui::Rgba,
    border_subtle: gpui::Rgba,
    ink: gpui::Rgba,
    secondary: gpui::Rgba,
    muted: gpui::Rgba,
    accent: gpui::Rgba,
    accent_tint: gpui::Rgba,
    strong: gpui::Rgba,
    on_strong: gpui::Rgba,
    success: gpui::Rgba,
    danger: gpui::Rgba,
    warning: gpui::Rgba,
    warning_tint: gpui::Rgba,
    on_danger: gpui::Rgba,
    on_success: gpui::Rgba,
}

impl Palette {
    fn for_theme(theme: ThemeMode) -> Self {
        match theme {
            ThemeMode::Ink => Self {
                bg: rgb(0x0e1015),
                sidebar: rgb(0x13151c),
                surface: rgb(0x181b23),
                surface_alt: rgb(0x212530),
                well: rgb(0x111319),
                border: rgb(0x2a2e3b),
                border_subtle: rgb(0x1f232e),
                ink: rgb(0xf3f3f7),
                secondary: rgb(0xa8abb6),
                muted: rgb(0x767a87),
                accent: rgb(0x0a84ff),
                accent_tint: rgb(0x132238),
                strong: rgb(0xf2f2f7),
                on_strong: rgb(0x15161a),
                success: rgb(0x32d74b),
                danger: rgb(0xff453a),
                warning: rgb(0xff9f0a),
                warning_tint: rgb(0x2a1f0f),
                on_danger: rgb(0xffffff),
                on_success: rgb(0x0e1410),
            },
            ThemeMode::Paper => Self {
                bg: rgb(0xf5f5f7),
                sidebar: rgb(0xededf1),
                surface: rgb(0xffffff),
                surface_alt: rgb(0xe8e9ef),
                well: rgb(0xf1f2f6),
                border: rgb(0xd3d5de),
                border_subtle: rgb(0xe2e4ec),
                ink: rgb(0x15161a),
                secondary: rgb(0x4e515c),
                muted: rgb(0x747885),
                accent: rgb(0x0071e3),
                accent_tint: rgb(0xe6f1fd),
                strong: rgb(0x15161a),
                on_strong: rgb(0xffffff),
                success: rgb(0x1f883d),
                danger: rgb(0xcf222e),
                warning: rgb(0xb25e00),
                warning_tint: rgb(0xfdf3e3),
                on_danger: rgb(0xffffff),
                on_success: rgb(0xffffff),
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

    fn jump_to_waiting_approval(&mut self, cx: &mut Context<Self>) {
        if let Some(chat_id) = self.state.jump_to_next_waiting_approval() {
            if let Some(rt) = &self.runtime {
                let _ = rt.switch_session(&chat_id);
            }
            self.state
                .refresh_active_previews(self.preview_surface.as_ref());
            cx.notify();
        }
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
        let attention = self.state.attention_summary();
        let model_label = self
            .state
            .selected_model_choice()
            .map(|m| m.label.clone())
            .unwrap_or_else(|| self.state.selected_model.clone());

        let focus_handle = self.focus_handle.clone();
        let chats_snapshot: Vec<_> = self.state.chats.values().cloned().collect();
        let session_count = chats_snapshot.len();
        let routines_snapshot = self.state.routines.clone();
        let pending_approvals: Vec<PendingApproval> = active
            .as_ref()
            .map(|c| c.pending_approvals.clone())
            .unwrap_or_default();
        let active_has_approval = !pending_approvals.is_empty();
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
        let transcript_empty =
            items.is_empty() && diff_cards.is_empty() && preview_cards.is_empty();

        let composer_display = if self.state.composer_text.is_empty() {
            "Ask Claude, Codex, Gemini, or Copilot…".to_owned()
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
            // Compact solid sidebar rail: sessions, attention-ring banner, routines
            .child(
                div()
                    .flex()
                    .flex_col()
                    .w(px(256.0))
                    .h_full()
                    .p(px(12.0))
                    .gap(px(10.0))
                    .bg(palette.sidebar)
                    .border_r_1()
                    .border_color(palette.border_subtle)
                    // Brand & theme toggle row
                    .child(
                        div()
                            .flex()
                            .justify_between()
                            .items_center()
                            .px(px(2.0))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(7.0))
                                    .child(
                                        div()
                                            .w(px(8.0))
                                            .h(px(8.0))
                                            .rounded(px(999.0))
                                            .bg(if attention.total_pending_approvals > 0 {
                                                palette.warning
                                            } else if self.state.daemon_connected {
                                                palette.success
                                            } else {
                                                palette.muted
                                            }),
                                    )
                                    .child(
                                        div()
                                            .text_sm()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(palette.ink)
                                            .child("Clanker"),
                                    ),
                            )
                            .child(
                                div()
                                    .px(px(8.0))
                                    .py(px(3.0))
                                    .rounded(px(999.0))
                                    .bg(palette.surface)
                                    .border_1()
                                    .border_color(palette.border)
                                    .text_xs()
                                    .text_color(palette.secondary)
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
                    // Daemon status & quick session controls
                    .child(
                        div()
                            .flex()
                            .justify_between()
                            .items_center()
                            .px(px(2.0))
                            .pb(px(8.0))
                            .border_b_1()
                            .border_color(palette.border_subtle)
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(palette.muted)
                                    .child(daemon_badge),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(5.0))
                                    .child(
                                        div()
                                            .px(px(7.0))
                                            .py(px(3.0))
                                            .rounded(px(6.0))
                                            .bg(palette.surface)
                                            .border_1()
                                            .border_color(palette.border)
                                            .text_xs()
                                            .text_color(palette.secondary)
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
                                            .px(px(8.0))
                                            .py(px(3.0))
                                            .rounded(px(6.0))
                                            .bg(palette.strong)
                                            .text_xs()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(palette.on_strong)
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
                    // Attention-ring jump banner when any session awaits approval
                    .children((attention.total_pending_approvals > 0).then(|| {
                        render_sidebar_attention_banner(&palette, &attention, view_cx)
                    }))
                    // Compact section heading
                    .child(
                        div()
                            .flex()
                            .justify_between()
                            .items_center()
                            .px(px(4.0))
                            .child(
                                div()
                                    .text_xs()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(palette.muted)
                                    .child("SESSIONS"),
                            )
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(palette.muted)
                                    .child(format!("{session_count}")),
                            ),
                    )
                    // Sessions list
                    .child(
                        div()
                            .id("sidebar-sessions")
                            .flex()
                            .flex_col()
                            .flex_1()
                            .gap(px(4.0))
                            .overflow_y_scroll()
                            .children(chats_snapshot.into_iter().map(|chat| {
                                let selected = chat.id == active_chat_id;
                                let chat_id_for_click = chat.id.clone();
                                let sub_badge = if chat.subscribers > 0 {
                                    format!("{} sub", chat.subscribers)
                                } else {
                                    "local".to_owned()
                                };
                                let approval_count = chat.pending_approval_count();
                                let needs_attention = approval_count > 0;
                                let row_bg = if selected {
                                    palette.surface_alt
                                } else if needs_attention {
                                    palette.warning_tint
                                } else {
                                    palette.sidebar
                                };
                                let row_border = if needs_attention {
                                    palette.warning
                                } else if selected {
                                    palette.border
                                } else {
                                    palette.sidebar
                                };

                                div()
                                    .flex()
                                    .flex_col()
                                    .gap(px(4.0))
                                    .px(px(9.0))
                                    .py(px(7.0))
                                    .rounded(px(9.0))
                                    .bg(row_bg)
                                    .border_1()
                                    .border_color(row_border)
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
                                                    .gap(px(7.0))
                                                    .overflow_hidden()
                                                    .child(render_session_status_dot(
                                                        &palette,
                                                        needs_attention,
                                                        chat.running,
                                                    ))
                                                    .child(
                                                        div()
                                                            .text_xs()
                                                            .font_weight(if selected || needs_attention {
                                                                FontWeight::SEMIBOLD
                                                            } else {
                                                                FontWeight::MEDIUM
                                                            })
                                                            .text_color(if selected || needs_attention {
                                                                palette.ink
                                                            } else {
                                                                palette.secondary
                                                            })
                                                            .child(chat.title.clone()),
                                                    ),
                                            )
                                            .child(if needs_attention {
                                                div()
                                                    .px(px(6.0))
                                                    .py(px(1.0))
                                                    .rounded(px(999.0))
                                                    .bg(palette.warning)
                                                    .text_xs()
                                                    .font_weight(FontWeight::BOLD)
                                                    .text_color(palette.on_strong)
                                                    .flex_shrink_0()
                                                    .child(format!("{approval_count}"))
                                            } else {
                                                div()
                                                    .text_xs()
                                                    .text_color(palette.muted)
                                                    .flex_shrink_0()
                                                    .child(sub_badge)
                                            }),
                                    )
                                    .children(needs_attention.then(|| {
                                        let label = if approval_count == 1 {
                                            "Waiting for approval".to_owned()
                                        } else {
                                            format!("{approval_count} approvals waiting")
                                        };
                                        div()
                                            .text_xs()
                                            .text_color(palette.warning)
                                            .child(label)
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
                            .bg(palette.well)
                            .border_1()
                            .border_color(palette.border_subtle)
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
                                                .gap(px(6.0))
                                                .child(
                                                    div()
                                                        .w(px(6.0))
                                                        .h(px(6.0))
                                                        .rounded(px(999.0))
                                                        .bg(state_color),
                                                )
                                                .child(
                                                    div()
                                                        .text_xs()
                                                        .text_color(palette.ink)
                                                        .child(routine.title.clone()),
                                                ),
                                        )
                                        .child(
                                            div()
                                                .text_xs()
                                                .text_color(state_color)
                                                .child(meta),
                                        ),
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
                    .px(px(20.0))
                    .py(px(14.0))
                    .gap(px(12.0))
                    // Compact Header
                    .child(
                        div()
                            .flex()
                            .justify_between()
                            .items_center()
                            .pb(px(10.0))
                            .border_b_1()
                            .border_color(palette.border_subtle)
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(8.0))
                                    .child(
                                        div()
                                            .text_base()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(palette.ink)
                                            .child(title),
                                    )
                                    .children(is_busy.then(|| {
                                        div()
                                            .px(px(8.0))
                                            .py(px(2.0))
                                            .rounded(px(999.0))
                                            .bg(palette.accent_tint)
                                            .border_1()
                                            .border_color(palette.accent)
                                            .text_xs()
                                            .font_weight(FontWeight::MEDIUM)
                                            .text_color(palette.accent)
                                            .child("Streaming")
                                    })),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(8.0))
                                    .children((attention.total_pending_approvals > 0).then(|| {
                                        render_header_attention_pill(&palette, &attention, view_cx)
                                    }))
                                    .children(total_tokens.map(|tok| {
                                        div()
                                            .px(px(8.0))
                                            .py(px(3.0))
                                            .rounded(px(999.0))
                                            .bg(palette.surface)
                                            .border_1()
                                            .border_color(palette.border_subtle)
                                            .text_xs()
                                            .text_color(palette.secondary)
                                            .child(format!("{tok} tok"))
                                    }))
                                    .child(
                                        div()
                                            .text_xs()
                                            .text_color(palette.muted)
                                            .child("GPUI · Hybrid 3D"),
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
                            .children(transcript_empty.then(|| {
                                div()
                                    .flex()
                                    .flex_col()
                                    .gap(px(4.0))
                                    .p(px(16.0))
                                    .rounded(px(12.0))
                                    .bg(palette.surface)
                                    .border_1()
                                    .border_color(palette.border_subtle)
                                    .child(
                                        div()
                                            .text_sm()
                                            .font_weight(FontWeight::SEMIBOLD)
                                            .text_color(palette.ink)
                                            .child("Ready in native desktop mode"),
                                    )
                                    .child(
                                        div()
                                            .text_xs()
                                            .text_color(palette.secondary)
                                            .child("Type below to start a turn or select any shared clankerd session from the sidebar."),
                                    )
                            }))
                            .children({
                                let items_len = items.len();
                                items.into_iter().enumerate().map(|(idx, item)| {
                                let is_user = matches!(item.role, MessageRole::User);
                                let is_thought = matches!(item.role, MessageRole::Thought);
                                let (label, badge_color) = match &item.role {
                                    MessageRole::User => ("You".to_owned(), palette.accent),
                                    MessageRole::Assistant => {
                                        ("Assistant".to_owned(), palette.ink)
                                    }
                                    MessageRole::Thought => {
                                        ("Thought".to_owned(), palette.muted)
                                    }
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

                                let row_bg = if is_user {
                                    palette.surface_alt
                                } else if is_thought {
                                    palette.bg
                                } else {
                                    palette.surface
                                };
                                let row_border = if is_user {
                                    palette.border
                                } else {
                                    palette.border_subtle
                                };

                                div()
                                    .flex()
                                    .flex_col()
                                    .gap(px(6.0))
                                    .child(
                                        div()
                                            .flex()
                                            .flex_col()
                                            .gap(px(4.0))
                                            .px(px(13.0))
                                            .py(px(10.0))
                                            .rounded(px(11.0))
                                            .bg(row_bg)
                                            .border_1()
                                            .border_color(row_border)
                                            .child(
                                                div()
                                                    .text_xs()
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(badge_color)
                                                    .child(label),
                                            )
                                            .children({
                                                let turn_done = !is_busy || idx + 1 < items_len;
                                                if matches!(item.role, MessageRole::Assistant)
                                                    && item.text.contains("```")
                                                {
                                                    extract_segments(&item.text, turn_done)
                                                        .into_iter()
                                                        .map(|seg| match seg {
                                                            TranscriptSegment::Text(t) => div()
                                                                .text_sm()
                                                                .text_color(palette.ink)
                                                                .child(t)
                                                                .into_any_element(),
                                                            TranscriptSegment::UiBlock(outcome) => {
                                                                render_clanker_ui_outcome(
                                                                    &palette, outcome, view_cx,
                                                                )
                                                                .into_any_element()
                                                            }
                                                        })
                                                        .collect::<Vec<_>>()
                                                } else {
                                                    vec![div()
                                                        .text_sm()
                                                        .text_color(if is_thought {
                                                            palette.secondary
                                                        } else {
                                                            palette.ink
                                                        })
                                                        .child(item.text)
                                                        .into_any_element()]
                                                }
                                            }),
                                    )
                                    .children(
                                        matching_diffs
                                            .into_iter()
                                            .map(|card| render_diff_card(&palette, card)),
                                    )
                                    .children(matching_previews.into_iter().map(|card| {
                                        render_preview_card(&palette, card, view_cx)
                                    }))
                            })
                            .collect::<Vec<_>>()
                            })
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
                            .bg(palette.warning_tint)
                            .border_1()
                            .border_color(palette.warning)
                            .child(
                                div()
                                    .flex()
                                    .justify_between()
                                    .items_center()
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap(px(7.0))
                                            .child(render_attention_ring_dot(&palette))
                                            .child(
                                                div()
                                                    .text_xs()
                                                    .font_weight(FontWeight::BOLD)
                                                    .text_color(palette.warning)
                                                    .child(format!(
                                                        "Approval required · {}",
                                                        approval.tool_name
                                                    )),
                                            ),
                                    )
                                    .children((extra_count > 0).then(|| {
                                        div()
                                            .text_xs()
                                            .text_color(palette.secondary)
                                            .child(format!("+{extra_count} more"))
                                    })),
                            )
                            .child(
                                div()
                                    .px(px(10.0))
                                    .py(px(7.0))
                                    .rounded(px(8.0))
                                    .bg(palette.well)
                                    .border_1()
                                    .border_color(palette.border_subtle)
                                    .text_sm()
                                    .text_color(palette.ink)
                                    .child(detail),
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
                                                    .px(px(11.0))
                                                    .py(px(6.0))
                                                    .rounded(px(8.0))
                                                    .bg(palette.success)
                                                    .text_xs()
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(palette.on_success)
                                                    .cursor_pointer()
                                                    .on_mouse_down(
                                                        MouseButton::Left,
                                                        view_cx.listener(
                                                            move |this, _ev, _window, cx| {
                                                                this.respond_approval(
                                                                    &action_once,
                                                                    true,
                                                                    ApprovalScope::Once,
                                                                    cx,
                                                                );
                                                            },
                                                        ),
                                                    )
                                                    .child("Allow once"),
                                            )
                                            .children(approval.can_always_allow.then(|| {
                                                div()
                                                    .px(px(10.0))
                                                    .py(px(6.0))
                                                    .rounded(px(8.0))
                                                    .bg(palette.surface)
                                                    .border_1()
                                                    .border_color(palette.border)
                                                    .text_xs()
                                                    .font_weight(FontWeight::MEDIUM)
                                                    .text_color(palette.ink)
                                                    .cursor_pointer()
                                                    .on_mouse_down(
                                                        MouseButton::Left,
                                                        view_cx.listener(
                                                            move |this, _ev, _window, cx| {
                                                                this.respond_approval(
                                                                    &action_always,
                                                                    true,
                                                                    ApprovalScope::Always,
                                                                    cx,
                                                                );
                                                            },
                                                        ),
                                                    )
                                                    .child("Allow always")
                                            })),
                                    )
                                    .child(
                                        div()
                                            .px(px(10.0))
                                            .py(px(6.0))
                                            .rounded(px(8.0))
                                            .bg(palette.surface)
                                            .border_1()
                                            .border_color(palette.danger)
                                            .text_xs()
                                            .font_weight(FontWeight::MEDIUM)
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
                            .rounded(px(14.0))
                            .bg(palette.surface)
                            .border_1()
                            .border_color(if active_has_approval {
                                palette.warning
                            } else if is_busy {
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
                                    .pt(px(6.0))
                                    .border_t_1()
                                    .border_color(palette.border_subtle)
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap(px(6.0))
                                            .child(
                                                div()
                                                    .px(px(10.0))
                                                    .py(px(4.0))
                                                    .rounded(px(999.0))
                                                    .bg(palette.surface_alt)
                                                    .border_1()
                                                    .border_color(palette.border)
                                                    .text_xs()
                                                    .font_weight(FontWeight::MEDIUM)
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
                                                    .child(model_label),
                                            )
                                            .children((queued_count > 0).then(|| {
                                                div()
                                                    .px(px(8.0))
                                                    .py(px(4.0))
                                                    .rounded(px(999.0))
                                                    .bg(palette.accent_tint)
                                                    .border_1()
                                                    .border_color(palette.accent)
                                                    .text_xs()
                                                    .font_weight(FontWeight::MEDIUM)
                                                    .text_color(palette.accent)
                                                    .child(format!("{queued_count} queued"))
                                            })),
                                    )
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap(px(10.0))
                                            .child(
                                                div()
                                                    .text_xs()
                                                    .text_color(palette.muted)
                                                    .child("Enter send · Shift+Enter newline"),
                                            )
                                            .child(
                                                div()
                                                    .px(px(13.0))
                                                    .py(px(5.0))
                                                    .rounded(px(999.0))
                                                    .bg(if is_busy && composer_empty {
                                                        palette.danger
                                                    } else {
                                                        palette.strong
                                                    })
                                                    .text_xs()
                                                    .font_weight(FontWeight::SEMIBOLD)
                                                    .text_color(if is_busy && composer_empty {
                                                        palette.on_danger
                                                    } else {
                                                        palette.on_strong
                                                    })
                                                    .cursor_pointer()
                                                    .on_mouse_down(
                                                        MouseButton::Left,
                                                        view_cx.listener(
                                                            |this, _ev, _window, cx| {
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
                                                            },
                                                        ),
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
                    ),
            )
    }
}

fn render_attention_ring_dot(palette: &Palette) -> impl IntoElement {
    div()
        .flex()
        .items_center()
        .justify_center()
        .w(px(12.0))
        .h(px(12.0))
        .flex_shrink_0()
        .rounded(px(999.0))
        .border_1()
        .border_color(palette.warning)
        .child(
            div()
                .w(px(6.0))
                .h(px(6.0))
                .rounded(px(999.0))
                .bg(palette.warning),
        )
}

fn render_session_status_dot(
    palette: &Palette,
    needs_attention: bool,
    running: bool,
) -> impl IntoElement {
    if needs_attention {
        div()
            .flex()
            .items_center()
            .justify_center()
            .w(px(11.0))
            .h(px(11.0))
            .flex_shrink_0()
            .rounded(px(999.0))
            .border_1()
            .border_color(palette.warning)
            .child(
                div()
                    .w(px(5.0))
                    .h(px(5.0))
                    .rounded(px(999.0))
                    .bg(palette.warning),
            )
    } else {
        div()
            .w(px(7.0))
            .h(px(7.0))
            .flex_shrink_0()
            .rounded(px(999.0))
            .bg(if running {
                palette.success
            } else {
                palette.border
            })
    }
}

fn render_sidebar_attention_banner(
    palette: &Palette,
    attention: &AttentionSummary,
    cx: &Context<ClankerWindow>,
) -> impl IntoElement {
    let heading = if attention.total_pending_approvals == 1 {
        "1 approval waiting".to_owned()
    } else {
        format!("{} approvals waiting", attention.total_pending_approvals)
    };
    let subtitle = if attention.other_sessions_waiting > 0 {
        let target = attention
            .next_waiting_title
            .as_deref()
            .unwrap_or("waiting session");
        if attention.sessions_waiting > 1 {
            format!("{} sessions · Next: {target}", attention.sessions_waiting)
        } else {
            format!("In {target}")
        }
    } else {
        "Waiting in active chat".to_owned()
    };
    let cta = if attention.other_sessions_waiting > 0 {
        "Jump →"
    } else {
        "Active"
    };

    div()
        .flex()
        .items_center()
        .justify_between()
        .gap(px(8.0))
        .px(px(10.0))
        .py(px(8.0))
        .rounded(px(10.0))
        .bg(palette.warning_tint)
        .border_1()
        .border_color(palette.warning)
        .cursor_pointer()
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(|this, _ev, _window, cx| {
                this.jump_to_waiting_approval(cx);
            }),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(8.0))
                .overflow_hidden()
                .child(render_attention_ring_dot(palette))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(1.0))
                        .overflow_hidden()
                        .child(
                            div()
                                .text_xs()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(palette.ink)
                                .child(heading),
                        )
                        .child(
                            div()
                                .text_xs()
                                .text_color(palette.secondary)
                                .child(subtitle),
                        ),
                ),
        )
        .child(
            div()
                .px(px(8.0))
                .py(px(3.0))
                .rounded(px(999.0))
                .bg(palette.warning)
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(palette.on_strong)
                .flex_shrink_0()
                .child(cta),
        )
}

fn render_header_attention_pill(
    palette: &Palette,
    attention: &AttentionSummary,
    cx: &Context<ClankerWindow>,
) -> impl IntoElement {
    let label = if attention.other_sessions_waiting > 0 {
        format!("{} waiting · Jump →", attention.total_pending_approvals)
    } else if attention.active_chat_pending == 1 {
        "1 approval pending".to_owned()
    } else {
        format!("{} approvals pending", attention.active_chat_pending)
    };

    div()
        .flex()
        .items_center()
        .gap(px(6.0))
        .px(px(9.0))
        .py(px(3.0))
        .rounded(px(999.0))
        .bg(palette.warning_tint)
        .border_1()
        .border_color(palette.warning)
        .cursor_pointer()
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(|this, _ev, _window, cx| {
                this.jump_to_waiting_approval(cx);
            }),
        )
        .child(render_attention_ring_dot(palette))
        .child(
            div()
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(palette.warning)
                .child(label),
        )
}

fn render_clanker_ui_outcome(
    palette: &Palette,
    outcome: UiBlockOutcome,
    cx: &Context<ClankerWindow>,
) -> impl IntoElement {
    match outcome {
        UiBlockOutcome::Pending { label } => div()
            .flex()
            .items_center()
            .gap(px(6.0))
            .px(px(10.0))
            .py(px(5.0))
            .rounded(px(999.0))
            .bg(palette.well)
            .border_1()
            .border_color(palette.border_subtle)
            .child(
                div()
                    .w(px(6.0))
                    .h(px(6.0))
                    .rounded(px(999.0))
                    .bg(palette.accent),
            )
            .child(div().text_xs().text_color(palette.secondary).child(label))
            .into_any_element(),
        UiBlockOutcome::Fallback { raw } => div()
            .p(px(9.0))
            .rounded(px(8.0))
            .bg(palette.well)
            .border_1()
            .border_color(palette.border_subtle)
            .text_xs()
            .text_color(palette.secondary)
            .child(raw)
            .into_any_element(),
        UiBlockOutcome::Ready { block, streaming } => {
            render_clanker_ui_card(palette, block, streaming, cx).into_any_element()
        }
    }
}

fn render_clanker_ui_actions(
    palette: &Palette,
    actions: Vec<ActionSpec>,
    state: &std::collections::BTreeMap<String, f64>,
    streaming: bool,
    cx: &Context<ClankerWindow>,
) -> Option<gpui::AnyElement> {
    if actions.is_empty() {
        return None;
    }
    let state_snapshot = state.clone();
    Some(
        div()
            .flex()
            .flex_wrap()
            .gap(px(6.0))
            .pt(px(6.0))
            .border_t_1()
            .border_color(palette.border_subtle)
            .children(actions.into_iter().map(move |action| {
                let prefill = interpolate_template(&action.prompt, &state_snapshot);
                let bg = if action.primary {
                    palette.accent_tint
                } else {
                    palette.well
                };
                let border = if action.primary {
                    palette.accent
                } else {
                    palette.border
                };
                let fg = if action.primary {
                    palette.accent
                } else {
                    palette.ink
                };
                let mut btn = div()
                    .px(px(10.0))
                    .py(px(4.0))
                    .rounded(px(7.0))
                    .bg(bg)
                    .border_1()
                    .border_color(border)
                    .text_xs()
                    .font_weight(if action.primary {
                        FontWeight::SEMIBOLD
                    } else {
                        FontWeight::MEDIUM
                    })
                    .text_color(fg)
                    .child(action.label);
                if !streaming {
                    btn = btn.cursor_pointer().on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, _ev, _window, cx| {
                            this.state.composer_text = prefill.clone();
                            cx.notify();
                        }),
                    );
                }
                btn
            }))
            .into_any_element(),
    )
}

fn render_clanker_ui_body(
    palette: &Palette,
    kind: UiBlockKind,
    streaming: bool,
    cx: &Context<ClankerWindow>,
) -> gpui::AnyElement {
    match kind {
        UiBlockKind::Metric(spec) => div()
            .flex()
            .flex_wrap()
            .gap(px(8.0))
            .children(spec.items.into_iter().map(|item| {
                let delta_color = match item.trend.as_str() {
                    "up" => palette.success,
                    "down" => palette.danger,
                    _ => palette.secondary,
                };
                let spark = if item.sparkline.len() >= 2 {
                    Some(unicode_sparkline(&item.sparkline))
                } else {
                    None
                };
                div()
                    .flex()
                    .flex_col()
                    .gap(px(3.0))
                    .min_w(px(116.0))
                    .p(px(9.0))
                    .rounded(px(9.0))
                    .bg(palette.well)
                    .border_1()
                    .border_color(palette.border_subtle)
                    .child(
                        div()
                            .text_xs()
                            .text_color(palette.secondary)
                            .child(item.label),
                    )
                    .child(
                        div()
                            .flex()
                            .items_baseline()
                            .gap(px(6.0))
                            .child(
                                div()
                                    .text_sm()
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(palette.ink)
                                    .child(item.value),
                            )
                            .children((!item.delta.is_empty()).then(|| {
                                div()
                                    .text_xs()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(delta_color)
                                    .child(item.delta)
                            })),
                    )
                    .children(spark.map(|s| div().text_xs().text_color(palette.accent).child(s)))
                    .children(
                        (!item.note.is_empty())
                            .then(|| div().text_xs().text_color(palette.muted).child(item.note)),
                    )
            }))
            .into_any_element(),
        UiBlockKind::Chart(spec) => {
            let max_val = spec
                .series
                .iter()
                .flat_map(|s| s.values.iter().copied())
                .map(f64::abs)
                .fold(1e-9_f64, f64::max);
            let first = spec.series.first();
            div()
                .flex()
                .flex_col()
                .gap(px(6.0))
                .children(spec.labels.iter().enumerate().map(|(i, lbl)| {
                    let val = first.and_then(|s| s.values.get(i)).copied().unwrap_or(0.0);
                    let pct = ((val.abs() / max_val) * 180.0).clamp(4.0, 180.0) as f32;
                    let fmt = format_number(val, spec.decimals, &spec.prefix, &spec.unit);
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(2.0))
                        .child(
                            div()
                                .flex()
                                .justify_between()
                                .child(div().text_xs().text_color(palette.ink).child(lbl.clone()))
                                .child(div().text_xs().text_color(palette.secondary).child(fmt)),
                        )
                        .child(
                            div().h(px(6.0)).rounded(px(999.0)).bg(palette.well).child(
                                div()
                                    .w(px(pct))
                                    .h(px(6.0))
                                    .rounded(px(999.0))
                                    .bg(palette.accent),
                            ),
                        )
                }))
                .into_any_element()
        }
        UiBlockKind::Plot(spec) => div()
            .flex()
            .flex_col()
            .gap(px(6.0))
            .children(spec.curves.into_iter().map(|c| {
                let spark = unicode_sparkline(&c.samples);
                div()
                    .flex()
                    .flex_col()
                    .gap(px(2.0))
                    .p(px(8.0))
                    .rounded(px(8.0))
                    .bg(palette.well)
                    .child(
                        div()
                            .flex()
                            .justify_between()
                            .child(
                                div()
                                    .text_xs()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(palette.ink)
                                    .child(c.label),
                            )
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(palette.muted)
                                    .child(format!("[{}, {}]", spec.x_min, spec.x_max)),
                            ),
                    )
                    .child(div().text_sm().text_color(palette.accent).child(spark))
            }))
            .children((!spec.params.is_empty()).then(|| {
                div()
                    .flex()
                    .flex_wrap()
                    .gap(px(6.0))
                    .children(spec.params.into_iter().map(|p| {
                        div()
                            .px(px(8.0))
                            .py(px(3.0))
                            .rounded(px(6.0))
                            .bg(palette.well)
                            .border_1()
                            .border_color(palette.border_subtle)
                            .text_xs()
                            .text_color(palette.secondary)
                            .child(format!(
                                "{} = {}",
                                p.label,
                                format_number(p.value, None, "", &p.unit)
                            ))
                    }))
            }))
            .into_any_element(),
        UiBlockKind::Calc(spec) => {
            div()
                .flex()
                .flex_col()
                .gap(px(8.0))
                .children((!spec.inputs.is_empty()).then(|| {
                    div()
                        .flex()
                        .flex_wrap()
                        .gap(px(6.0))
                        .children(spec.inputs.into_iter().map(|inp| {
                            div()
                                .px(px(8.0))
                                .py(px(4.0))
                                .rounded(px(7.0))
                                .bg(palette.well)
                                .border_1()
                                .border_color(palette.border_subtle)
                                .text_xs()
                                .text_color(palette.secondary)
                                .child(format!(
                                    "{}: {}",
                                    inp.label,
                                    format_number(inp.value, None, &inp.prefix, &inp.unit)
                                ))
                        }))
                }))
                .child(div().flex().flex_wrap().gap(px(8.0)).children(
                    spec.outputs.into_iter().map(|o| {
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(2.0))
                            .min_w(px(120.0))
                            .p(px(9.0))
                            .rounded(px(9.0))
                            .bg(if o.highlight {
                                palette.accent_tint
                            } else {
                                palette.well
                            })
                            .border_1()
                            .border_color(if o.highlight {
                                palette.accent
                            } else {
                                palette.border_subtle
                            })
                            .child(div().text_xs().text_color(palette.secondary).child(o.label))
                            .child(
                                div()
                                    .text_sm()
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(palette.ink)
                                    .child(o.formatted),
                            )
                    }),
                ))
                .into_any_element()
        }
        UiBlockKind::Compare(spec) => {
            let cols = spec.columns;
            div()
                .flex()
                .flex_col()
                .gap(px(4.0))
                .child(
                    div()
                        .flex()
                        .gap(px(8.0))
                        .pb(px(4.0))
                        .border_b_1()
                        .border_color(palette.border_subtle)
                        .child(
                            div()
                                .flex_1()
                                .text_xs()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(palette.secondary)
                                .child(spec.feature_label),
                        )
                        .children(cols.iter().map(|c| {
                            div()
                                .flex_1()
                                .text_xs()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(if c.highlight {
                                    palette.accent
                                } else {
                                    palette.ink
                                })
                                .child(if c.badge.is_empty() {
                                    c.label.clone()
                                } else {
                                    format!("{} ({})", c.label, c.badge)
                                })
                        })),
                )
                .children(spec.rows.into_iter().map(|r| {
                    div()
                        .flex()
                        .gap(px(8.0))
                        .py(px(3.0))
                        .border_b_1()
                        .border_color(palette.border_subtle)
                        .child(
                            div()
                                .flex_1()
                                .text_xs()
                                .text_color(palette.secondary)
                                .child(r.feature),
                        )
                        .children(cols.iter().enumerate().map(|(i, _c)| {
                            let cell = r.values.get(i);
                            let (txt, color) = match cell {
                                Some(CompareCell::Bool(true)) => ("✓".to_owned(), palette.success),
                                Some(CompareCell::Bool(false)) => ("—".to_owned(), palette.muted),
                                Some(CompareCell::Text(s)) => (s.clone(), palette.ink),
                                None => ("—".to_owned(), palette.muted),
                            };
                            div().flex_1().text_xs().text_color(color).child(txt)
                        }))
                }))
                .into_any_element()
        }
        UiBlockKind::Map(spec) => div()
            .flex()
            .flex_col()
            .gap(px(5.0))
            .children(spec.pins.into_iter().map(|pin| {
                let coords = format!("{:.4}, {:.4}", pin.lat, pin.lng);
                div()
                    .flex()
                    .justify_between()
                    .items_center()
                    .px(px(8.0))
                    .py(px(5.0))
                    .rounded(px(7.0))
                    .bg(palette.well)
                    .child(
                        div()
                            .text_xs()
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(palette.ink)
                            .child(if pin.note.is_empty() {
                                pin.label
                            } else {
                                format!("{} · {}", pin.label, pin.note)
                            }),
                    )
                    .child(div().text_xs().text_color(palette.muted).child(coords))
            }))
            .children(spec.is_route.then(|| {
                div()
                    .text_xs()
                    .text_color(palette.secondary)
                    .child(format!("Straight-line route: {:.1} km", spec.distance_km))
            }))
            .into_any_element(),
        UiBlockKind::Group(spec) => {
            let is_grid = spec.layout == "grid";
            let mut container = div().flex().gap(px(8.0));
            if is_grid {
                container = container.flex_wrap();
            } else {
                container = container.flex_col();
            }
            container
                .children(spec.items.into_iter().map(|child| {
                    let mut sub = div()
                        .flex()
                        .flex_col()
                        .gap(px(6.0))
                        .p(px(9.0))
                        .rounded(px(9.0))
                        .bg(palette.bg)
                        .border_1()
                        .border_color(palette.border_subtle);
                    if is_grid {
                        sub = sub.min_w(px(210.0)).flex_1();
                    }
                    let title = child
                        .block
                        .title
                        .clone()
                        .unwrap_or_else(|| child.tab_label.clone());
                    let badge = child.block.block_type.to_ascii_uppercase();
                    let child_actions = render_clanker_ui_actions(
                        palette,
                        child.block.actions,
                        &child.block.state,
                        streaming,
                        cx,
                    );
                    sub.child(
                        div()
                            .flex()
                            .justify_between()
                            .items_center()
                            .child(
                                div()
                                    .text_xs()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(palette.ink)
                                    .child(title),
                            )
                            .child(div().text_xs().text_color(palette.muted).child(badge)),
                    )
                    .child(render_clanker_ui_body(
                        palette,
                        child.block.kind,
                        streaming,
                        cx,
                    ))
                    .children(child_actions)
                }))
                .into_any_element()
        }
    }
}

fn render_clanker_ui_card(
    palette: &Palette,
    block: PreparedBlock,
    streaming: bool,
    cx: &Context<ClankerWindow>,
) -> impl IntoElement {
    let badge = match &block.kind {
        UiBlockKind::Group(g) => g.layout.to_ascii_uppercase(),
        _ => block.block_type.to_ascii_uppercase(),
    };
    let actions = render_clanker_ui_actions(palette, block.actions, &block.state, streaming, cx);

    div()
        .flex()
        .flex_col()
        .gap(px(8.0))
        .mt(px(6.0))
        .p(px(11.0))
        .rounded(px(10.0))
        .bg(palette.surface)
        .border_1()
        .border_color(if streaming {
            palette.accent
        } else {
            palette.border
        })
        .child(
            div()
                .flex()
                .justify_between()
                .items_start()
                .gap(px(8.0))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(2.0))
                        .children(block.title.map(|t| {
                            div()
                                .text_xs()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(palette.ink)
                                .child(t)
                        }))
                        .children(
                            block
                                .subtitle
                                .map(|s| div().text_xs().text_color(palette.secondary).child(s)),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(6.0))
                        .children(streaming.then(|| {
                            div()
                                .px(px(6.0))
                                .py(px(2.0))
                                .rounded(px(999.0))
                                .bg(palette.accent_tint)
                                .text_xs()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(palette.accent)
                                .child("LIVE")
                        }))
                        .children((!streaming && block.skipped > 0).then(|| {
                            div()
                                .px(px(6.0))
                                .py(px(2.0))
                                .rounded(px(999.0))
                                .bg(palette.warning_tint)
                                .text_xs()
                                .text_color(palette.warning)
                                .child(format!("{} skipped", block.skipped))
                        }))
                        .child(
                            div()
                                .px(px(6.0))
                                .py(px(2.0))
                                .rounded(px(999.0))
                                .border_1()
                                .border_color(palette.border_subtle)
                                .text_xs()
                                .text_color(palette.muted)
                                .child(badge),
                        ),
                ),
        )
        .child(render_clanker_ui_body(palette, block.kind, streaming, cx))
        .children(actions)
}

fn render_diff_card(palette: &Palette, card: DiffCard) -> impl IntoElement {
    div()
        .flex()
        .flex_col()
        .gap(px(5.0))
        .p(px(10.0))
        .rounded(px(10.0))
        .bg(palette.well)
        .border_1()
        .border_color(palette.border_subtle)
        .child(
            div()
                .flex()
                .justify_between()
                .items_center()
                .child(
                    div()
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(palette.ink)
                        .child(format!("Diff · {}", card.file)),
                )
                .child(
                    div()
                        .flex()
                        .gap(px(6.0))
                        .child(
                            div()
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(palette.success)
                                .child(format!("+{}", card.added)),
                        )
                        .child(
                            div()
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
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
                palette.secondary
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
        .bg(palette.surface)
        .border_1()
        .border_color(palette.border)
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(2.0))
                .child(
                    div()
                        .text_xs()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(palette.ink)
                        .child(format!("{kind_label} · {}", card.display_name)),
                )
                .child(
                    div()
                        .text_xs()
                        .text_color(palette.secondary)
                        .child(thumb_label),
                ),
        )
        .child(
            div()
                .px(px(10.0))
                .py(px(5.0))
                .rounded(px(8.0))
                .bg(palette.accent_tint)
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
        let bounds = WindowBounds::Windowed(gpui::Bounds::centered(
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
